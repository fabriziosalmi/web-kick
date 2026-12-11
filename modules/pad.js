/**
 * The plate as an XY pad.
 *
 * A touch (or click) on the plate fires a hit whose pressure wave starts where
 * the finger is. Dragging takes over two macros: left to right is FILTER,
 * bottom to top is DRIVE, over the free area between the header and the deck.
 * A second finger throws the spiral.
 */

const DRAG_PX = 10;   // movement before a touch becomes a drag, so a tap stays a tap

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Pad {
    /**
     * h.enabled(): whether the pad is live (started and playing).
     * h.onHit(clientX, clientY), h.onXY(filter, drive), h.onSpiral().
     */
    constructor(canvas, h) {
        this.canvas = canvas;
        this.h = h;
        this.pointers = new Map();   // pointerId -> { x0, y0 }
        this.primary = null;
        this.dragging = false;
        this.thrown = false;
        this.x = 0; this.y = 0;      // last position of the primary pointer, client px

        canvas.addEventListener('pointerdown', (e) => this.down(e));
        canvas.addEventListener('pointermove', (e) => this.move(e));
        canvas.addEventListener('pointerup', (e) => this.up(e));
        canvas.addEventListener('pointercancel', (e) => this.up(e));
        canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    get active() { return this.primary !== null; }

    down(e) {
        if (!this.h.enabled()) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* already released */ }
        this.pointers.set(e.pointerId, { x0: e.clientX, y0: e.clientY });
        if (this.primary === null) {
            this.primary = e.pointerId;
            this.dragging = false;
            this.thrown = false;
            this.x = e.clientX; this.y = e.clientY;
            this.measure();
            this.h.onHit(e.clientX, e.clientY);
        } else if (!this.thrown) {
            // A second finger: once per gesture.
            this.thrown = true;
            this.h.onSpiral();
        }
    }

    move(e) {
        if (e.pointerId !== this.primary) return;
        const p = this.pointers.get(e.pointerId);
        this.x = e.clientX; this.y = e.clientY;
        if (!this.dragging && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < DRAG_PX) return;
        this.dragging = true;
        const v = this.values(e.clientX, e.clientY);
        this.h.onXY(v.filter, v.drive);
    }

    up(e) {
        if (!this.pointers.delete(e.pointerId)) return;
        if (e.pointerId === this.primary) {
            this.primary = null;
            this.dragging = false;
        }
    }

    /**
     * The DRIVE axis runs over the free area between the header and the deck,
     * measured at each touch, so it follows the layout.
     */
    measure() {
        this.top = document.querySelector('.bar.top').getBoundingClientRect().bottom;
        this.bottom = document.querySelector('.bar.deck').getBoundingClientRect().top;
        this.width = this.canvas.clientWidth;
    }

    values(cx, cy) {
        const margin = this.width * 0.04;
        return {
            filter: clamp01((cx - margin) / (this.width - 2 * margin)),
            drive: clamp01((this.bottom - cy) / Math.max(1, this.bottom - this.top)),
        };
    }
}
