/**
 * 电源体检 · 扩展入口
 *
 * 职责很薄：只做「从 EDA 取数据」和「把结果给用户看」两件事。
 * 所有判断逻辑都在 ../../src/core（纯 JS，不依赖 EDA，可在 Node 里单元测试）。
 */
import extensionConfig from '../extension.json' with { type: 'json' };
import { assembleSchematic } from '../../src/core/assemble.js';
import { runChecks } from '../../src/core/checks.js';
import { buildPowerTree } from '../../src/core/power-tree.js';
import { parseBom } from '../../src/core/parse/bom.js';
import { buildPanelHtml } from './report-html.ts';
import { renderReport, headline } from '../../src/core/report.js';

const REPORT_KEY = 'powerdoc-last-report';
const PARAMS_KEY = 'powerdoc-params';
const PENDING_KEY = 'powerdoc-pending';

type ParamMap = Record<string, Record<string, string>>;

/** 当前工程标识：补的参数只对同一个工程生效，避免 U1 的参数串到别的板子上 */
async function projectKey(): Promise<string> {
	try {
		const info = await (eda as any).dmt_Project?.getCurrentProjectInfo?.();
		const id = info?.uuid ?? info?.projectUuid ?? info?.name;
		if (id) return String(id);
	}
	catch { /* 拿不到就用默认键 */ }
	return 'default';
}

async function paramsKey(): Promise<string> {
	return `${PARAMS_KEY}:${await projectKey()}`;
}

/** 用户补过的参数（按位号 → 属性 → 值），会覆盖 BOM 里的同名属性 */
async function readParams(): Promise<ParamMap> {
	try {
		return ((eda as any).sys_Storage.getExtensionUserConfig(await paramsKey()) as ParamMap) ?? {};
	}
	catch {
		return {};
	}
}

function applyParams(components: any[], params: ParamMap): void {
	for (const c of components) {
		const p = params[c.designator];
		if (!p) continue;
		c.attrs = c.attrs ?? {};
		for (const [k, v] of Object.entries(p)) {
			if (v != null && v !== '') c.attrs[k] = String(v);
		}
	}
}

/** 从体检结果里收集"缺什么参数"，去重后交给补参数面板 */
function collectRequests(items: any[]): Array<{ designator: string; attr: string; example: string; label: string }> {
	const seen = new Set<string>();
	const out: Array<{ designator: string; attr: string; example: string; label: string }> = [];
	for (const i of items) {
		for (const r of i.requests ?? []) {
			const key = `${r.designator}:${r.attr}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(r);
		}
	}
	return out;
}

export function activate(status?: 'onStartupFinished', arg?: string): void {
	if (arg) console.log('[powerdoc] activate', status, arg);
	// 补参数面板保存后发消息回来，直接重新体检
	try {
		(eda as any).sys_MessageBus.subscribePublic('powerdoc:rerun', async () => {
			try { await (eda as any).sys_IFrame.closeIFrame('powerdoc-params'); }
			catch { /* 面板可能已关闭 */ }
			await powerCheck();
		});
		// 面板点「定位」时，由主进程去选中器件（面板拿不到 API 时的兜底）
		(eda as any).sys_MessageBus.subscribePublic('powerdoc:locate', async (msg: any) => {
			const des = msg?.designator;
			if (des) await locateDesignator(String(des));
		});
	}
	catch (e) { console.warn('[powerdoc] 消息总线订阅失败', e); }
}

/** 从多种候选字段里取值，避免依赖未公开的数据结构 */
function pick(obj: any, keys: string[]): any {
	for (const k of keys) {
		const v = k.split('.').reduce((a: any, part) => (a == null ? a : a[part]), obj);
		if (v != null && v !== '') return v;
	}
	return undefined;
}

const fileToText = async (file?: File) => (file ? await file.text() : '');

/** 任何一步都不能无限等待：超时就降级，别让转圈卡死 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T, label: string): Promise<T> {
	return Promise.race([
		promise.catch((e) => { console.warn(`[powerdoc] ${label} 失败`, e); return fallback; }),
		new Promise<T>((resolve) => {
			setTimeout(() => { console.warn(`[powerdoc] ${label} 超时 ${ms}ms`); resolve(fallback); }, ms);
		}),
	]);
}

/** BOM 是否被导出成了"整列拼成一行"的坏格式：同一串长文本套给所有位号 */
function bomLooksBroken(text: string): boolean {
	if (!text.trim()) return true;
	try {
		const comps = parseBom(text);
		if (comps.length < 2) return true;
		const vals = comps.map((c) => String(c.value ?? "")).filter(Boolean);
		if (!vals.length) return false;
		const bad = vals.filter((v) => v.length > 80 || (v.match(/,/g) ?? []).length >= 6);
		return bad.length / vals.length > 0.5;
	}
	catch {
		return true;
	}
}

let bomStatus = '未读取';

/** BOM：位号、型号、封装。默认模板不对时，再尝试带自定义列的模板 */
async function readBom(): Promise<string> {
	const fetchBom = async (props?: string[]) => {
		try {
			const f = await (eda as any).sch_ManufactureData.getBomFile(undefined, 'csv', undefined, undefined, undefined, props);
			return await fileToText(f);
		}
		catch (e) {
			console.warn('[powerdoc] BOM 读取失败', e);
			return "";
		}
	};

	const plain = await withTimeout(fetchBom(), 15000, "", "BOM 默认模板");
	if (!bomLooksBroken(plain)) { bomStatus = "默认模板"; return plain; }

	const wanted = ["Designator", "Comment", "Footprint", "Part", "Isat", "ILoad", "IoutMax", "Fsw", "Vin", "Vout"];
	const rich = await withTimeout(fetchBom(wanted), 15000, "", "BOM 自定义列模板");
	if (!bomLooksBroken(rich)) { bomStatus = "自定义列模板"; return rich; }

	bomStatus = "不可用（已忽略）";
	console.warn('[powerdoc] BOM 两份都不可用，改用网表推断');
	return "";
}

/** 网表：谁和谁连在一起 */
async function readNetlist(): Promise<string> {
	for (const type of ['PROTEL', 'PADS', 'EASYEDA'] as const) {
		try {
			const f = await withTimeout((eda as any).sch_ManufactureData.getNetlistFile(undefined, type), 15000, undefined, `网表 ${type}`);
			const text = await fileToText(f);
			if (text && text.trim()) return text;
		}
		catch (e) { console.warn('[powerdoc] 网表类型失败：', type, e); }
	}
	return '';
}

/** 运行轨迹：卡住时用来判断停在哪个接口 */
const runTrace: string[] = [];
function trace(msg: string): void {
	const line = `${new Date().toLocaleTimeString()} ${msg}`;
	runTrace.push(line);
	if (runTrace.length > 40) runTrace.shift();
	console.log('[powerdoc]', line);
}

/**
 * 引脚名（VIN / SW / FB / EN / PG）
 * 只读位号以 U/Q 开头的芯片——绝大多数是稳压器、驱动、放大器。
 * 90 个元件里只有十几个需要问，避免上百次往返把体检拖死。
 */
async function readPinNames(): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const api = (eda as any).sch_PrimitiveComponent;
	if (!api?.getAllPinsByPrimitiveId) { trace('引脚名：接口不可用'); return map; }

	try {
		// 先尝试一次拿全部元件（一次调用），失败再退回逐个查询
		let comps: any[] = [];
		try {
			comps = await withTimeout(Promise.resolve(api.getAll?.()), 10000, [], '元件列表 getAll');
		}
		catch { comps = []; }

		if (!Array.isArray(comps) || !comps.length) {
			const ids: string[] = await withTimeout(Promise.resolve(api.getAllPrimitiveId?.()), 10000, [], '元件 id 列表');
			comps = ids.map((id) => ({ id }));
			trace(`引脚名：getAll 不可用，退回逐个查询（${ids.length} 个）`);
		}

		const deadline = Date.now() + 20000;
		let chips = 0;
		for (const comp of comps) {
			if (Date.now() > deadline) { trace(`引脚名：超时，已处理 ${chips} 个芯片`); break; }
			let id = comp.id ?? comp.primitiveId;
			let des = pick(comp, ['designator', 'Designator', 'value.designator']);
			if (!des && id) {
				const full = await withTimeout(Promise.resolve(api.get(id)), 3000, undefined, `元件 ${id}`);
				des = pick(full, ['designator', 'Designator', 'value.designator']);
			}
			if (!id || !des || !/^[UQ]/i.test(String(des))) continue;

			const pins = await withTimeout(Promise.resolve(api.getAllPinsByPrimitiveId(id)), 3000, [], `引脚 ${des}`);
			for (const p of pins ?? []) {
				const number = pick(p, ['number', 'pinNumber', 'pin.number', 'id']);
				const name = pick(p, ['name', 'pinName', 'pin.name', 'functionName']);
				if (number && name) map.set(`${des}:${number}`, String(name));
			}
			chips++;
		}
		trace(`引脚名：${map.size} 条，读取了 ${chips} 个芯片`);
	}
	catch (e) {
		trace(`引脚名读取失败：${String(e)}`);
	}
	return map;
}

async function collect() {
	trace('1/3 读取 BOM');
	const bomText = await readBom();
	trace(`BOM ${bomText.length} 字符（${bomStatus}）`);
	trace('2/3 读取网表');
	const netlistText = await readNetlist();
	trace(`网表 ${netlistText.length} 字符`);
	trace('3/3 读取引脚名');
	const pinNames = await readPinNames();
	if (!netlistText.trim()) {
		throw new Error('拿不到网表。请确认当前打开的是原理图/工程，并且已经保存过。');
	}
	const schematic = assembleSchematic({ bomText, netlistText, pinNames });
	applyParams(schematic.components, await readParams());
	return schematic;
}

/** 一键体检 */
export async function powerCheck(): Promise<void> {
	try {
		(eda as any).sys_LoadingAndProgressBar?.createLoading?.();
		const schematic = await collect();
		const { items, tree } = runChecks(schematic);
		const text = renderReport(items, tree);

		try {
			await (eda as any).sys_Storage.setExtensionUserConfig(REPORT_KEY, { text, summary: headline(items), at: Date.now() });
		}
		catch (e) { console.warn('[powerdoc] 报告暂存失败', e); }

		console.log(text);
		// 弹窗是所有客户端版本上都可靠的展示方式，先保证用户一定看得到报告
		(eda as any).sys_Dialog.showInformationMessage(text, `电源体检 v${extensionConfig.version}`);
		(eda as any).sys_ToastMessage?.showMessage?.(headline(items));
	}
	catch (e: any) {
		console.error(e);
		(eda as any).sys_Dialog.showInformationMessage(String(e?.message ?? e), '电源体检 · 出错了');
	}
	finally {
		(eda as any).sys_LoadingAndProgressBar?.destroyLoading?.();
	}
}

/** 诊断：把读到的原始数据打出来，便于适配不同版本的网表格式 */
export async function powerDump(): Promise<void> {
	try {
		const bomText = await readBom();
		const netlistText = await readNetlist();
		const pins = await readPinNames();
		let identified = '';
		try {
			const schematic = assembleSchematic({ bomText, netlistText, pinNames: pins });
			const tree = buildPowerTree(schematic);
			const kinds: Record<string, number> = {};
			for (const { d } of tree.detections) kinds[d.kind] = (kinds[d.kind] ?? 0) + 1;
			const railNames = [...tree.rails.keys()];
			const stageNames = (tree.stages ?? []).map((st: any) => `${st.inductor.designator}+${st.mosfets.map((m: any) => m.designator).join('/')}`);
			identified = [
				`识别：${Object.entries(kinds).map(([k, v]) => `${k}×${v}`).join('，')}`,
				`电源轨：${railNames.join('，') || '无'}`,
				`分立功率级：${stageNames.join('；') || '无'}`,
			].join('\n');
		}
		catch (e) { identified = `识别失败：${String(e)}`; }

		const preview = [
			`BOM ${bomText.length} 字符（${bomStatus}）：`,
			bomText.slice(0, 1200),
			'',
			`网表 ${netlistText.length} 字符：`,
			netlistText.slice(0, 1200),
			'',
			`引脚名 ${pins.size} 条`,
			'',
			(() => {
				try {
					const comps = parseBom(bomText);
					const sample = comps.slice(0, 6).map((c: any) => `${c.designator}=${c.value ?? '?'}`);
					return `BOM 解析出 ${comps.length} 个元件：${sample.join('，')}`;
				}
				catch (e) { return `BOM 解析失败：${String(e)}`; }
			})(),
			'',
			identified,
			'',
			'运行轨迹：',
			...runTrace.slice(-10),
		].join('\n');
		console.log('[powerdoc] 原始数据\n', bomText, '\n---\n', netlistText, '\n---', pins);
		(eda as any).sys_Dialog.showInformationMessage(preview, `电源体检 · 诊断（v${extensionConfig.version}）`);
	}
	catch (e: any) {
		(eda as any).sys_Dialog.showInformationMessage(String(e?.message ?? e), '电源体检 · 诊断失败');
	}
}

/** 补参数：把"缺什么"变成"问你几个数" */
export async function fillParams(): Promise<void> {
	try {
		const schematic = await collect();
		const { items } = runChecks(schematic);
		const requests = collectRequests(items ?? []);
		if (!requests.length) {
			(eda as any).sys_ToastMessage?.showMessage?.('没有需要补的参数，当前数据够用');
			return;
		}
		const existing = await readParams();
		const key = await paramsKey();
		await (eda as any).sys_Storage.setExtensionUserConfig(PENDING_KEY, { requests, existing, key, at: Date.now() });
		await (eda as any).sys_IFrame.openIFrame('/iframe/params.html', 520, 560, 'powerdoc-params', { title: '补参数' });
	}
	catch (e: any) {
		console.error(e);
		(eda as any).sys_Dialog.showInformationMessage(String(e?.message ?? e), '电源体检 · 补参数失败');
	}
}

/** 图文报告：把数据直接写进页面，不依赖 iframe 与扩展的通信 */
export async function powerPanel(): Promise<void> {
	try {
		const cfg = (eda as any).sys_Storage.getExtensionUserConfig(REPORT_KEY) as { text?: string; summary?: string } | undefined;
		if (!cfg?.text) {
			(eda as any).sys_Dialog.showInformationMessage('还没有报告，请先点「一键体检」', '电源体检');
			return;
		}

		const html = buildPanelHtml(cfg.text, cfg.summary ?? '');
		let opened = false;

		// 首选：数据内联的 data URL，页面自身就是完整的，不需要再读取任何东西
		try {
			const bytes = new TextEncoder().encode(html);
			let bin = '';
			for (const b of bytes) bin += String.fromCharCode(b);
			const result = await (eda as any).sys_IFrame.openIFrame(`data:text/html;base64,${btoa(bin)}`, 460, 640, 'powerdoc', { title: '电源体检' });
			opened = result !== false;
		}
		catch (e) { console.warn('[powerdoc] data URL 面板失败，尝试包内页面', e); }

		// 退路：包内静态页面（依赖 iframe 能访问存储）
		if (!opened) {
			try { await (eda as any).sys_IFrame.openIFrame('/iframe/powerdoc.html', 460, 640, 'powerdoc', { title: '电源体检' }); }
			catch { await (eda as any).sys_IFrame.openIFrame('iframe/powerdoc.html', 460, 640, 'powerdoc', {}); }
		}
		trace('图文报告已打开');
	}
	catch (e: any) {
		(eda as any).sys_Dialog.showInformationMessage(`图文面板打不开：${String(e?.message ?? e)}\n请改用「一键体检」查看文本报告`, '电源体检');
	}
}

/** 在原理图里选中并缩放到某个位号 */
async function locateDesignator(designator: string): Promise<boolean> {
	try {
		const api = (eda as any).sch_PrimitiveComponent;
		const all = await api.getAll();
		const hit = (all ?? []).find((c: any) => (c.designator ?? c.value?.designator) === designator);
		if (!hit) {
			(eda as any).sys_ToastMessage?.showMessage?.(`没在原理图里找到 ${designator}`);
			return false;
		}
		const id = hit.id ?? hit.primitiveId ?? hit.value?.id;
		await (eda as any).sch_SelectControl.doSelectPrimitives([id]);
		await (eda as any).dmt_EditorControl.zoomToSelectedPrimitives();
		return true;
	}
	catch (e) {
		console.warn('[powerdoc] 定位失败', e);
		return false;
	}
}

/** 只看上次的报告，不重新计算——体检卡住时的保险出口 */
export function lastReport(): void {
	try {
		const cfg = (eda as any).sys_Storage.getExtensionUserConfig(REPORT_KEY);
		(eda as any).sys_Dialog.showInformationMessage(cfg?.text ?? '还没有报告，请先点「一键体检」', '电源体检 · 上次结果');
	}
	catch (e: any) {
		(eda as any).sys_Dialog.showInformationMessage(String(e?.message ?? e), '电源体检 · 读取失败');
	}
}

/** 保留 SDK 的 About */
export function about(): void {
	(eda as any).sys_Dialog.showInformationMessage(
		(eda as any).sys_I18n.text('EasyEDA extension SDK v', undefined, undefined, extensionConfig.version),
		'电源体检',
	);
}
