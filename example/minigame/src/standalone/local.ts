import { banner } from '../shared/banner';
import { gameGlobal } from '../shared/session';

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export const soloLayout = {
    width: 320,
    height: 480,
    loadMain: { x: 16, y: 220, w: 200, h: 40 },
};

interface CanvasContext {
    fillRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    beginPath(): void;
    arc(x: number, y: number, r: number, start: number, end: number): void;
    fill(): void;
    roundRect?(x: number, y: number, w: number, h: number, r: number): void;
    drawImage(image: unknown, x: number, y: number, w?: number, h?: number): void;
    setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void;
    fillStyle: string;
    font: string;
}

interface SoloImage {
    src: string;
    onload: null | (() => void);
    onerror: null | (() => void);
}

interface SoloCanvas {
    width: number;
    height: number;
    getContext(kind: '2d'): CanvasContext;
}

interface SystemInfo {
    windowWidth: number;
    windowHeight: number;
    pixelRatio: number;
}

interface SoloWx {
    createCanvas(): SoloCanvas;
    onTouchStart(
        cb: (event: {
            touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }>;
        }) => void
    ): void;
    offTouchStart?(
        cb: (event: {
            touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }>;
        }) => void
    ): void;
    getSystemInfoSync?: () => SystemInfo;
    createImage?: () => SoloImage;
    loadSubpackage(options: {
        name: string;
        success?: () => void;
        fail?: (err: { errMsg: string }) => void;
    }): void;
}

declare const wx: SoloWx;

export function bootStandalone(): { lines: string[] } {
    const lines = ['standalone', banner];
    if (typeof wx === 'undefined' || !wx.createCanvas) {
        lines.push('api-missing createCanvas');
        return { lines };
    }
    const info = systemInfo();
    const canvas = wx.createCanvas();
    canvas.width = Math.round(soloLayout.width * info.pixelRatio);
    canvas.height = Math.round(soloLayout.height * info.pixelRatio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform?.(info.pixelRatio, 0, 0, info.pixelRatio, 0, 0);
    let mark: SoloImage | undefined;
    let ignore = false;
    const draw = () => {
        ctx.fillStyle = '#7BDCF2';
        ctx.fillRect(0, 0, soloLayout.width, soloLayout.height);
        ctx.fillStyle = '#DFF8FF';
        ctx.beginPath();
        ctx.arc(36, 64, 18, 0, Math.PI * 2);
        ctx.arc(58, 54, 24, 0, Math.PI * 2);
        ctx.arc(84, 64, 17, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#65C9E7';
        ctx.beginPath();
        ctx.arc(30, 488, 130, Math.PI, Math.PI * 2);
        ctx.arc(280, 494, 150, Math.PI, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#174B5F';
        ctx.font = 'bold 28px sans-serif';
        ctx.fillText('独立启航', 16, 42);
        ctx.font = '11px sans-serif';
        ctx.fillText('独立分包也能率先点亮天空', 17, 62);
        paintPanel(ctx, 16, 126, 288, 72, 14, '#FFFDEF');
        ctx.fillStyle = '#174B5F';
        ctx.font = 'bold 11px sans-serif';
        lines.forEach((line, index) => ctx.fillText(line, 28, 148 + index * 18));
        if (mark) {
            ctx.drawImage(mark, 224, 52, 72, 72);
        }
        paintPanel(
            ctx,
            soloLayout.loadMain.x,
            soloLayout.loadMain.y + 4,
            soloLayout.loadMain.w,
            soloLayout.loadMain.h,
            12,
            '#318AA0'
        );
        paintPanel(
            ctx,
            soloLayout.loadMain.x,
            soloLayout.loadMain.y,
            soloLayout.loadMain.w,
            soloLayout.loadMain.h,
            12,
            '#FFD447'
        );
        ctx.fillStyle = '#174B5F';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText('进入阳光总动员  ▶', soloLayout.loadMain.x + 16, soloLayout.loadMain.y + 26);
        ctx.font = '9px sans-serif';
        ctx.fillText('load __GAME__', soloLayout.loadMain.x + 16, soloLayout.loadMain.y + 37);
        ctx.font = '11px sans-serif';
        ctx.fillText('同一块画布，继续下一段冒险', 16, 292);
    };
    if (wx.createImage) {
        const image = wx.createImage();
        image.onload = () => {
            mark = image;
            lines.push('mark ok');
            draw();
        };
        image.onerror = () => {
            lines.push('mark error');
            draw();
        };
        image.src = 'standalone/assets/mark.png';
    }
    const onTouch = (event: {
        touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }>;
    }) => {
        if (ignore) {
            return;
        }
        const touch = event.touches[0];
        if (!touch) {
            return;
        }
        const point = toLogical(touch, info);
        const rect = soloLayout.loadMain;
        const hit =
            point.x >= rect.x &&
            point.x < rect.x + rect.w &&
            point.y >= rect.y &&
            point.y < rect.y + rect.h;
        if (!hit) {
            return;
        }
        if (!wx.loadSubpackage) {
            lines.push('api-missing loadSubpackage');
            draw();
            return;
        }
        wx.loadSubpackage({
            name: '__GAME__',
            success: () => {
                lines.push('main loaded');
            },
            fail: (err) => {
                lines.push(err.errMsg);
                draw();
            },
        });
    };
    wx.onTouchStart(onTouch);
    gameGlobal().screen = {
        canvas,
        release() {
            ignore = true;
            wx.offTouchStart?.(onTouch);
        },
    };
    draw();
    return { lines };
}

function paintPanel(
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

function systemInfo(): { windowWidth: number; windowHeight: number; pixelRatio: number } {
    const fallback = {
        windowWidth: soloLayout.width,
        windowHeight: soloLayout.height,
        pixelRatio: 1,
    };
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

function toLogical(
    touch: { clientX?: number; x?: number; clientY?: number; y?: number },
    info: { windowWidth: number; windowHeight: number }
): { x: number; y: number } {
    const clientX = touch.clientX ?? touch.x ?? -1;
    const clientY = touch.clientY ?? touch.y ?? -1;
    return {
        x: clientX * (soloLayout.width / info.windowWidth),
        y: clientY * (soloLayout.height / info.windowHeight),
    };
}
