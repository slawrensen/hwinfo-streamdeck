/**
 * Three PCs' reading lists as the panel gets them (the sensorTree groups),
 * in HWiNFO's own label style with invented values: an AMD CPU with an
 * NVIDIA card, an Intel CPU with its own graphics beside an NVIDIA card,
 * and the first PC after its card was swapped for an AMD one. The names are
 * as long as HWiNFO makes them, and the traps are HWiNFO's own: a pump and a
 * fan both labelled by the header they sit on, core loads ahead of the
 * total, a page file load beside the memory's.
 */
type Row = readonly [label: string, unit: string, value: number, type: number];
export type PanelReading = { key: string; keys: string[]; label: string; unit: string; type: number; value: number; display: string };
export type PanelGroup = { name: string; readings: PanelReading[] };

const T = { temp: 1, volt: 2, fan: 3, power: 5, clock: 6, usage: 7, other: 8 } as const;

/** The reading id carries HWiNFO's type in its high byte, as real ones do. */
function group(name: string, sensor: string, rows: readonly Row[]): PanelGroup {
	return {
		name,
		readings: rows.map(([label, unit, value, type], i) => {
			const key = `${sensor}:0:${((type << 24) + i).toString(16)}`;
			return { key, keys: [key], label, unit, type, value, display: `${value} ${unit}` };
		})
	};
}
const each = (n: number, row: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => row(i));

const SYSTEM = group("System: Example X870E Workstation", "f0000301", [["Virtual Memory Committed", "MB", 61210, T.other], ["Virtual Memory Load", "%", 78.1, T.other], ["Physical Memory Used", "MB", 52371, T.other], ["Physical Memory Load", "%", 80.6, T.other], ["Page File Usage", "%", 1.2, T.other]]);
const RYZEN = group("CPU [#0]: AMD Ryzen 9 9950X3D", "f0000300", [
	...each(4, (i): Row => [`Core ${i} VID`, "V", 1.1, T.volt]),
	...each(4, (i): Row => [`Core ${i} Clock (perf #${i + 1})`, "MHz", 5300 + i, T.clock]),
	...each(8, (i): Row => [`Core ${i >> 1} T${i & 1} Usage`, "%", 10 + i, T.usage]),
	["Max CPU/Thread Usage", "%", 71, T.usage],
	["Total CPU Usage", "%", 32.7, T.usage],
	["Total CPU Utility", "%", 44.7, T.usage]
]);
const RYZEN_MORE = group("CPU [#0]: AMD Ryzen 9 9950X3D: Enhanced", "f0000501", [["CPU (Tctl/Tdie)", "°C", 62.6, T.temp], ["CPU Die (average)", "°C", 58, T.temp], ["CPU CCD1 (Tdie)", "°C", 57, T.temp], ["Core 0", "°C", 55, T.temp], ["CPU Package Power", "W", 137, T.power], ["CPU SoC Power (SVI3 TFN)", "W", 21, T.power], ["CPU PPT", "W", 137.2, T.power], ["CPU PPT Limit", "%", 50.8, T.usage]]);
const BOARD = group("MSI MPG X870E CARBON WIFI (MS-7E49) (Nuvoton NCT6687D)", "f7006687", [["CPU", "°C", 60, T.temp], ["System", "°C", 41, T.temp], ["CPU", "RPM", 1117, T.fan], ["PUMP SYS1", "RPM", 1769, T.fan], ["System 1", "RPM", 1148, T.fan], ["System 2", "RPM", 608, T.fan]]);
const PSU = group("Corsair AX1500i", "fc04a100", [["GPU/CPU 1 Power", "W", 55, T.power], ["PSU Fan", "RPM", 0, T.fan]]);
const OTHERS = [
	group("DDR5 DIMM [#1]: Corsair CMP64GX5M2B6400C32 (P0 CHANNEL A/DIMMA2)", "f0000900", [["SPD Hub Temperature", "°C", 47, T.temp], ["DRAM Read Bandwidth", "Gbps", 12, T.other]]),
	group("PresentMon", "f0000ff0", [["Framerate (Presented) (avg)", "FPS", 0, T.other], ["GPU Busy (avg)", "ms", 0, T.other]])
];
const GEFORCE = group("dGPU [#0]: NVIDIA GeForce RTX 5080: GIGABYTE GeForce RTX 5080 WINDFORCE OC SFF 16G (GV-N5080WF3OC-16GD)", "e0002000", [
	["GPU Temperature", "°C", 39.8, T.temp],
	["GPU Memory Junction Temperature", "°C", 54, T.temp],
	["GPU Fan1", "RPM", 0, T.fan],
	["GPU 12VHPWR Power", "W", 45.7, T.power],
	["GPU Core (NVVDD) Input Power (sum)", "W", 19.7, T.power],
	["GPU Power", "W", 51.2, T.power],
	["GPU Power Limit (max)", "W", 400, T.power],
	["GPU Clock", "MHz", 2677, T.clock],
	["GPU Memory Controller Load", "%", 1, T.usage],
	["GPU Core Load", "%", 3, T.usage],
	["GPU Memory Usage", "%", 16.8, T.usage],
	["GPU D3D Usage", "%", 5, T.usage],
	["GPU Memory Allocated", "MB", 2738, T.other]
]);
const RADEON = group("GPU [#0]: AMD Radeon RX 9070 XT: Sapphire Nitro+ AMD Radeon RX 9070 XT 16GB (100-448NITRO)", "e0001000", [["GPU Temperature", "°C", 44, T.temp], ["GPU Hot Spot Temperature", "°C", 52, T.temp], ["GPU VR VDDC Temperature", "°C", 49, T.temp], ["GPU Fan", "RPM", 0, T.fan], ["GPU ASIC Power", "W", 31, T.power], ["Total Board Power (TBP)", "W", 42, T.power], ["GPU Clock", "MHz", 210, T.clock], ["GPU Utilization", "%", 3, T.usage], ["GPU D3D Usage", "%", 4, T.usage]]);

const INTEL: readonly PanelGroup[] = [
	group("System: ASUS ROG STRIX Z790-E GAMING WIFI", "f0000301", [["Virtual Memory Load", "%", 68.5, T.other], ["Physical Memory Used", "MB", 18342, T.other], ["Physical Memory Load", "%", 56.3, T.other]]),
	group("CPU [#0]: Intel Core i7-13700K", "f0000300", [...each(4, (i): Row => [`P-core ${i} Clock`, "MHz", 5300, T.clock]), ...each(8, (i): Row => [`P-core ${i >> 1} T${i & 1} Usage`, "%", 12, T.usage]), ["Max CPU/Thread Usage", "%", 41, T.usage], ["Total CPU Usage", "%", 9.7, T.usage]]),
	group("CPU [#0]: Intel Core i7-13700K: DTS", "f0000400", [...each(4, (i): Row => [`P-core ${i}`, "°C", 48 + i, T.temp]), ["Core Max", "°C", 58, T.temp], ["Core Temperatures (avg)", "°C", 48, T.temp]]),
	group("CPU [#0]: Intel Core i7-13700K: Enhanced", "f0000500", [["CPU Package", "°C", 59, T.temp], ["CPU IA Cores", "°C", 58, T.temp], ["CPU Package Power", "W", 61.2, T.power], ["IA Cores Power", "W", 48.1, T.power]]),
	group("ASUS ROG STRIX Z790-E GAMING WIFI (Nuvoton NCT6798D)", "f7006798", [["CPU", "°C", 51, T.temp], ["VRM", "°C", 47, T.temp], ["Chassis1", "RPM", 812, T.fan], ["CPU", "RPM", 1240, T.fan], ["AIO Pump", "RPM", 2710, T.fan]]),
	OTHERS[1] as PanelGroup,
	group("GPU [#0]: Intel UHD Graphics 770", "e0000500", [["GPU Clock", "MHz", 300, T.clock], ["GPU D3D Usage", "%", 1, T.usage]]),
	group("GPU [#1]: NVIDIA GeForce RTX 4070: Gigabyte GeForce RTX 4070 WINDFORCE OC 12G (GV-N4070WF3OC-12GD)", "e0002000", [["GPU Temperature", "°C", 47, T.temp], ["GPU Hot Spot Temperature", "°C", 58, T.temp], ["GPU Fan1", "RPM", 0, T.fan], ["GPU Power", "W", 28.4, T.power], ["GPU Core Load", "%", 4, T.usage], ["GPU D3D Usage", "%", 5, T.usage], ["GPU Memory Usage", "%", 14, T.usage]])
];

export const CATALOGS = {
	amd: [SYSTEM, RYZEN, RYZEN_MORE, BOARD, ...OTHERS, PSU, GEFORCE] as readonly PanelGroup[],
	intel: INTEL,
	/** `amd` after its card was swapped. */
	swapped: [SYSTEM, RYZEN, RYZEN_MORE, BOARD, ...OTHERS, PSU, RADEON] as readonly PanelGroup[]
};
