import { workerMode } from './build-flags';
import { award, lookup } from './shared/points';
import { gameGlobal, readScore, resetScore, type StageApi } from './shared/session';

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export const layout = {
    width: 320,
    height: 480,
    play: { x: 16, y: 188, w: 140, h: 32 },
    stageOne: { x: 164, y: 188, w: 140, h: 32 },
    stageTwo: { x: 16, y: 226, w: 140, h: 32 },
    preload: { x: 164, y: 226, w: 140, h: 32 },
    loadBonus: { x: 16, y: 264, w: 140, h: 32 },
    openData: { x: 164, y: 264, w: 140, h: 32 },
    worker: { x: 16, y: 302, w: 140, h: 32 },
    restart: { x: 164, y: 302, w: 140, h: 32 },
    target: { x: 202, y: 52, r: 30 },
};

type Mode = 'menu' | 'playing' | 'failed' | 'ended';

interface CanvasContext {
    fillRect(x: number, y: number, w: number, h: number): void;
    clearRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    beginPath(): void;
    arc(x: number, y: number, r: number, start: number, end: number): void;
    fill(): void;
    stroke?(): void;
    roundRect?(x: number, y: number, w: number, h: number, r: number): void;
    drawImage(image: unknown, x: number, y: number, w?: number, h?: number): void;
    setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
    fillStyle: string;
    strokeStyle?: string;
    lineWidth?: number;
    globalAlpha?: number;
    font: string;
}

interface WxImage {
    src: string;
    width: number;
    height: number;
    onload: null | (() => void);
    onerror: null | (() => void);
}

interface WxAudio {
    src: string;
    play(): void;
    onError(cb: () => void): void;
}

interface ProgressUpdate {
    progress: number;
    totalBytesWritten?: number;
    totalBytesExpectedToWrite?: number;
}

interface SubpackageTask {
    name?: string;
    packageType?: string;
    success?: (res?: unknown) => void;
    fail?: (err: { errMsg: string }) => void;
    complete?: () => void;
}

interface SubpackageHandle {
    onProgressUpdate?(cb: (res: ProgressUpdate) => void): void;
}

interface WorkerHandle {
    onMessage(cb: (message: { total: number }) => void): void;
    postMessage(message: { samples: number[] }): void;
    terminate(): void;
}

interface SystemInfo {
    windowWidth: number;
    windowHeight: number;
    pixelRatio: number;
}

interface GameCanvas {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasContext;
}

interface SharedCanvas {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasContext;
}

interface WxApi {
    createCanvas?: () => GameCanvas;
    onTouchStart?: (
        cb: (event: {
            touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }>;
        }) => void
    ) => void;
    offTouchStart?: (
        cb: (event: {
            touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }>;
        }) => void
    ) => void;
    getSystemInfoSync?: () => SystemInfo;
    createImage?: () => WxImage;
    createInnerAudioContext?: () => WxAudio;
    loadSubpackage?: (task: SubpackageTask) => SubpackageHandle | void;
    preDownloadSubpackage?: (task: SubpackageTask) => void;
    getOpenDataContext?: () => {
        canvas: SharedCanvas;
        postMessage(message: { score: number }): void;
    };
    createWorker?: (path: string) => WorkerHandle;
}

declare const wx: WxApi;
declare function requestAnimationFrame(cb: () => void): number;
declare function cancelAnimationFrame(id: number): void;

const lines: string[] = [];
let mode: Mode = 'menu';
let misses = 0;
let imageState = 'image pending';
let audioState = 'audio pending';
let loadState = 'idle';
let preloadState = 'preload idle';
let workerState = 'worker idle';
let workerHandle: WorkerHandle | undefined;
let sharedCanvas: SharedCanvas | undefined;
let mainImage: WxImage | undefined;
let screenCanvas: GameCanvas | undefined;
let screenCtx: CanvasContext | undefined;
let activeStage: StageApi | undefined;
let rafId = 0;
let redraw = (): void => undefined;

function setLine(prefix: string, value: string): void {
    const next = lines.filter((line) => !line.startsWith(prefix));
    next.push(prefix + value);
    lines.length = 0;
    lines.push(...next);
}

export function hitRect(x: number, y: number, rect: Rect): boolean {
    return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

function systemInfo(): SystemInfo {
    const fallback = { windowWidth: layout.width, windowHeight: layout.height, pixelRatio: 1 };
    if (typeof wx === 'undefined' || !wx.getSystemInfoSync) {
        return fallback;
    }
    const info = wx.getSystemInfoSync();
    return {
        windowWidth: info.windowWidth || fallback.windowWidth,
        windowHeight: info.windowHeight || fallback.windowHeight,
        pixelRatio: info.pixelRatio || 1,
    };
}

function pointOf(touch: { clientX?: number; x?: number; clientY?: number; y?: number }): {
    x: number;
    y: number;
} {
    const info = systemInfo();
    const clientX = touch.clientX ?? touch.x ?? -1;
    const clientY = touch.clientY ?? touch.y ?? -1;
    return {
        x: clientX * (layout.width / info.windowWidth),
        y: clientY * (layout.height / info.windowHeight),
    };
}

const palette = {
    sky: '#7BDCF2',
    sun: '#FFD447',
    ink: '#174B5F',
    cloud: '#FFFDEF',
    leaf: '#71D6A0',
    coral: '#FF8B73',
};

function draw(ctx: CanvasContext, canvas: { width: number; height: number }): void {
    ctx.fillStyle = palette.sky;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    paintCloud(ctx, 18, 22, 0.8);
    paintCloud(ctx, 260, 82, 0.55);
    ctx.fillStyle = '#65C9E7';
    ctx.beginPath();
    ctx.arc(28, 486, 118, Math.PI, Math.PI * 2);
    ctx.arc(262, 492, 150, Math.PI, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = palette.ink;
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText('阳光总动员', 16, 42);
    ctx.font = '10px sans-serif';
    ctx.fillText('收集光芒，点亮今天', 17, 59);
    paintPill(ctx, 16, 65, 54, 21, palette.cloud, mode);
    paintPill(ctx, 76, 65, 78, 21, palette.sun, 'score:' + readScore());
    paintSun(ctx);

    roundPanel(ctx, 12, 94, 296, 86, 14, palette.cloud);
    ctx.fillStyle = palette.ink;
    ctx.font = 'bold 9px sans-serif';
    ctx.fillText('冒险面板', 22, 108);
    ctx.font = '9px sans-serif';
    const status = [
        loadState,
        preloadState,
        'exec bonus ' + String(gameGlobal().exec.bonus ?? 0),
        gameGlobal().bonus?.label ?? 'bonus idle',
        workerState,
        imageState + ' / ' + audioState,
    ];
    status.forEach((line, index) => {
        const column = index % 2;
        const row = Math.floor(index / 2);
        ctx.fillText(line, 22 + column * 146, 124 + row * 16);
    });
    ctx.fillStyle = '#37839A';
    ctx.font = '8px sans-serif';
    lines.slice(0, 2).forEach((line, index) => {
        ctx.fillText(line, 22, 169 + index * 9);
    });

    paintButton(ctx, layout.play, '开始游戏', palette.sun, '▶');
    paintButton(ctx, layout.stageOne, '晴空关卡', palette.leaf, '1');
    paintButton(ctx, layout.stageTwo, '云朵关卡', '#83C8FF', '2');
    paintButton(ctx, layout.preload, '预载奖励', '#C5B5FF', '↓');
    paintButton(ctx, layout.loadBonus, '领取奖励', palette.coral, '★');
    paintButton(ctx, layout.openData, '开放数据', '#8FE0E7', '☁');
    paintButton(ctx, layout.worker, 'Worker 计算', '#A9DF70', '⚙');
    paintButton(ctx, layout.restart, '重新开始', '#FFF6DB', '↻');

    roundPanel(ctx, 12, 340, 296, 68, 14, palette.cloud);
    if (activeStage) {
        activeStage.paint?.(ctx);
    } else {
        paintSceneMessage(ctx);
    }
    if (mode === 'ended') {
        paintSparkle(ctx, 211, 24, palette.coral);
        paintSparkle(ctx, 294, 92, palette.sun);
    }
    if (!sharedCanvas) {
        ctx.fillStyle = '#37839A';
        ctx.font = '9px sans-serif';
        ctx.fillText('mpbuild 游戏实验室', 16, 454);
    }
}

function roundPanel(
    ctx: CanvasContext,
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    color: string
): void {
    ctx.fillStyle = color;
    if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, radius);
        ctx.fill();
        return;
    }
    ctx.fillRect(x, y, w, h);
}

function paintCloud(ctx: CanvasContext, x: number, y: number, scale: number): void {
    ctx.fillStyle = '#DFF8FF';
    ctx.beginPath();
    ctx.arc(x, y, 10 * scale, 0, Math.PI * 2);
    ctx.arc(x + 13 * scale, y - 5 * scale, 13 * scale, 0, Math.PI * 2);
    ctx.arc(x + 29 * scale, y, 10 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(x - 2 * scale, y, 34 * scale, 9 * scale);
}

function paintPill(
    ctx: CanvasContext,
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    text: string
): void {
    roundPanel(ctx, x, y, w, h, h / 2, color);
    ctx.fillStyle = palette.ink;
    ctx.font = 'bold 10px sans-serif';
    ctx.fillText(text, x + 9, y + 15);
}

function paintSun(ctx: CanvasContext): void {
    const { x, y, r } = layout.target;
    ctx.fillStyle = '#FFF1A3';
    ctx.beginPath();
    ctx.arc(x, y, r + 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = mode === 'failed' ? '#FFD98A' : palette.sun;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (mainImage && imageState === 'image ok') {
        ctx.drawImage(mainImage, x - 28, y - 28, 56, 56);
        return;
    }
    ctx.fillStyle = palette.ink;
    ctx.beginPath();
    ctx.arc(x - 9, y - 4, 2.5, 0, Math.PI * 2);
    ctx.arc(x + 9, y - 4, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y + 2, 10, 0.2, Math.PI - 0.2);
    ctx.stroke?.();
}

function paintSceneMessage(ctx: CanvasContext): void {
    const copy = {
        menu: ['迎着太阳，出发！', '点击“开始游戏”，点中太阳三次即可通关'],
        playing: ['追光进行时', '点中太阳 +10 分，别点到天空哦'],
        ended: ['满分晴天！', '三束光芒都收集到了，今天也要元气满满'],
        failed: ['就差一点点', '歇口气再出发，下一次一定会更好'],
    }[mode];
    ctx.fillStyle = palette.ink;
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(copy[0]!, 24, 363);
    ctx.font = '10px sans-serif';
    ctx.fillText(copy[1]!, 24, 383);
    if (mode === 'playing' || mode === 'failed') {
        ctx.fillStyle = palette.coral;
        for (let index = 0; index < 3; index += 1) {
            ctx.globalAlpha = index < 3 - misses ? 1 : 0.2;
            ctx.beginPath();
            ctx.arc(29 + index * 15, 396, 4, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#37839A';
        ctx.font = '9px sans-serif';
        ctx.fillText('剩余机会', 80, 399);
    }
}

function paintSparkle(ctx: CanvasContext, x: number, y: number, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(x - 2, y - 8, 4, 16);
    ctx.fillRect(x - 8, y - 2, 16, 4);
}

function paintButton(
    ctx: CanvasContext,
    rect: Rect,
    label: string,
    color: string,
    icon: string
): void {
    roundPanel(ctx, rect.x, rect.y + 3, rect.w, rect.h, 10, '#318AA0');
    roundPanel(ctx, rect.x, rect.y, rect.w, rect.h, 10, color);
    ctx.fillStyle = palette.cloud;
    ctx.beginPath();
    ctx.arc(rect.x + 16, rect.y + 16, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.ink;
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(icon, rect.x + 12, rect.y + 20);
    ctx.fillText(label, rect.x + 32, rect.y + 21);
}

function stopOpenData(): void {
    // 主域禁止 sharedCanvas.getContext。取消合成并丢掉引用即可：
    // 下一帧主画面自己重绘，不再 drawImage 这块共享画布。
    // 若必须清空共享画布上的像素，应 postMessage 让开放域 clearRect，不能在主域取 context。
    if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
    }
    rafId = 0;
    sharedCanvas = undefined;
}

function boot(): void {
    const global = gameGlobal();
    global.mainBooted = true;
    global.requestRender = () => redraw();
    if (typeof wx === 'undefined' || !wx.onTouchStart) {
        setLine('status ', 'api-missing createCanvas');
        return;
    }
    const handed = global.screen;
    const canvas = handed ? handed.canvas : wx.createCanvas?.();
    if (!canvas) {
        setLine('status ', 'api-missing createCanvas');
        return;
    }
    if (handed) {
        handed.release();
        global.screen = undefined;
    }
    const info = systemInfo();
    canvas.width = Math.round(layout.width * info.pixelRatio);
    canvas.height = Math.round(layout.height * info.pixelRatio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform?.(info.pixelRatio, 0, 0, info.pixelRatio, 0, 0);
    screenCanvas = canvas;
    screenCtx = ctx;
    const render = () => draw(ctx, canvas);
    redraw = render;
    if (wx.createImage) {
        const image = wx.createImage();
        image.onload = () => {
            imageState = 'image ok';
            render();
        };
        image.onerror = () => {
            imageState = 'image error';
            render();
        };
        image.src = 'assets/target.png';
        mainImage = image;
    } else {
        imageState = 'api-missing createImage';
    }
    let audio: WxAudio | undefined;
    if (wx.createInnerAudioContext) {
        audio = wx.createInnerAudioContext();
        audio.src = 'assets/hit.wav';
        audio.onError(() => {
            audioState = 'audio error';
            render();
        });
    } else {
        audioState = 'api-missing createInnerAudioContext';
    }
    const playHit = () => {
        if (!audio) {
            return;
        }
        audioState = 'audio ok';
        audio.play();
    };
    wx.onTouchStart((event) => {
        const touch = event.touches[0];
        if (!touch) {
            return;
        }
        const point = pointOf(touch);
        if (hitRect(point.x, point.y, layout.restart)) {
            stopOpenData();
            resetScore();
            misses = 0;
            mode = 'menu';
            loadState = 'idle';
            activeStage = undefined;
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.play)) {
            stopOpenData();
            resetScore();
            misses = 0;
            mode = 'playing';
            activeStage = undefined;
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.stageOne)) {
            stopOpenData();
            loadPackage('stage-one', () => {
                const stage = gameGlobal().stages['stage-one'];
                if (stage) {
                    stage.enter();
                }
                activeStage = stage;
                loadState = 'loaded stage-one score:' + readScore();
            });
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.stageTwo)) {
            stopOpenData();
            loadPackage('stage-two', () => {
                const stage = gameGlobal().stages['stage-two'];
                if (stage) {
                    stage.enter();
                }
                activeStage = stage;
                loadState = 'loaded stage-two';
            });
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.preload)) {
            stopOpenData();
            preloadBonus();
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.loadBonus)) {
            stopOpenData();
            loadPackage('bonus', () => {
                loadState = 'loaded bonus ' + (gameGlobal().bonus?.label ?? '');
            });
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.openData)) {
            showOpenData();
            render();
            return;
        }
        if (hitRect(point.x, point.y, layout.worker)) {
            stopOpenData();
            startWorker();
            render();
            return;
        }
        if (activeStage?.press?.(point.x, point.y)) {
            render();
            return;
        }
        if (mode !== 'playing') {
            return;
        }
        const dx = point.x - layout.target.x;
        const dy = point.y - layout.target.y;
        if (dx * dx + dy * dy <= layout.target.r * layout.target.r) {
            award('hit');
            playHit();
            if (readScore() >= lookup('hit') * 3) {
                mode = 'ended';
            }
        } else {
            misses += 1;
            if (misses >= 3) {
                mode = 'failed';
            }
        }
        render();
    });
    render();
}

function loadPackage(name: string, done: () => void): void {
    if (!wx.loadSubpackage) {
        loadState = 'api-missing loadSubpackage';
        return;
    }
    loadState = 'loading ' + name;
    let completed = false;
    const handle = wx.loadSubpackage({
        name,
        success: () => {
            completed = true;
            setLine('progress ', name + ' 100%');
            done();
            redraw();
        },
        fail: () => {
            completed = true;
            loadState = 'load-fail ' + name;
            redraw();
        },
        complete: () => undefined,
    });
    handle?.onProgressUpdate?.((res) => {
        if (completed) return;
        setLine('progress ', name + ' ' + res.progress + '%');
        redraw();
    });
}

function preloadBonus(): void {
    if (!wx.preDownloadSubpackage) {
        preloadState = 'api-missing preDownloadSubpackage';
        return;
    }
    wx.preDownloadSubpackage({
        name: 'bonus',
        success: () => {
            preloadState = 'preload downloaded';
            redraw();
        },
        fail: () => {
            preloadState = 'preload fail';
            redraw();
        },
    });
}

function showOpenData(): void {
    if (!wx.getOpenDataContext || !screenCtx) {
        loadState = 'api-missing getOpenDataContext';
        return;
    }
    const open = wx.getOpenDataContext();
    open.canvas.width = 180;
    open.canvas.height = 48;
    sharedCanvas = open.canvas;
    open.postMessage({ score: readScore() });
    const ctx = screenCtx;
    const tick = (): void => {
        rafId = requestAnimationFrame(() => {
            if (!sharedCanvas) {
                return;
            }
            ctx.fillStyle = '#FFFDEF';
            ctx.fillRect(16, 420, 180, 48);
            ctx.drawImage(sharedCanvas, 16, 420, 180, 48);
            tick();
        });
    };
    if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
    }
    tick();
    loadState = 'open local ' + readScore();
}

function startWorker(): void {
    const spawn = () => {
        if (!wx.createWorker) {
            workerState = 'api-missing createWorker';
            return;
        }
        if (workerHandle) {
            workerHandle.terminate();
        }
        workerHandle = wx.createWorker('workers/compute/index.js');
        workerHandle.onMessage((message) => {
            workerState = 'worker total ' + message.total;
            redraw();
        });
        workerHandle.postMessage({ samples: [1, 2, 3, 4] });
    };
    if (workerMode === 'subpackage') {
        if (!wx.preDownloadSubpackage) {
            workerState = 'api-missing preDownloadSubpackage';
            return;
        }
        wx.preDownloadSubpackage({
            packageType: 'workers',
            success: spawn,
            fail: () => {
                workerState = 'workers package not ready';
                redraw();
            },
        });
        return;
    }
    spawn();
}

boot();
