import { gameGlobal, markLoaded, type DrawContext, type StageApi } from '../../shared/session';

markLoaded('stage-two');

export const stageTwoHit = { x: 16, y: 340, w: 120, h: 28 };

const stage: StageApi = {
    name: 'stage-two',
    enter() {
        return 2;
    },
    paint(ctx: DrawContext) {
        ctx.fillStyle = '#318AA0';
        ctx.fillRect(stageTwoHit.x, stageTwoHit.y + 3, stageTwoHit.w, stageTwoHit.h);
        ctx.fillStyle = '#83C8FF';
        ctx.fillRect(stageTwoHit.x, stageTwoHit.y, stageTwoHit.w, stageTwoHit.h);
        ctx.fillStyle = '#174B5F';
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText('stage-two scene', 24, 358);
        ctx.font = '10px sans-serif';
        ctx.fillText('点击蓝色关卡按钮，不会加分', 150, 358);
        const note = gameGlobal().stageTwoNote;
        if (note) {
            ctx.fillStyle = '#174B5F';
            ctx.font = 'bold 13px sans-serif';
            ctx.fillText(note, 24, 392);
        }
    },
    press(x: number, y: number) {
        const box = stageTwoHit;
        const hit = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
        if (!hit) {
            return false;
        }
        gameGlobal().stageTwoNote = 'stage-two hit';
        gameGlobal().requestRender?.();
        return true;
    },
};
gameGlobal().stages['stage-two'] = stage;
