declare const wx: {
    getSharedCanvas(): { getContext(kind: '2d'): CanvasContext; width: number; height: number };
    onMessage(cb: (message: { score?: number }) => void): void;
};

interface CanvasContext {
    clearRect(x: number, y: number, w: number, h: number): void;
    fillRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    fillStyle: string;
    font: string;
}

const shared = wx.getSharedCanvas();

wx.onMessage((message) => {
    const ctx = shared.getContext('2d');
    ctx.clearRect(0, 0, shared.width, shared.height);
    ctx.fillStyle = '#FFD447';
    ctx.fillRect(0, 0, 6, shared.height);
    ctx.fillStyle = '#174B5F';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('local ' + String(message.score ?? 0), 14, 21);
    ctx.fillStyle = '#37839A';
    ctx.font = '9px sans-serif';
    ctx.fillText('开放域 · 本地示例分数', 14, 38);
});
