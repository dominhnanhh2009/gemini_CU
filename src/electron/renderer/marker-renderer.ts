import type { MarkerDrawView } from './api.js';

const canvas = document.getElementById('markerCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d');

function resizeCanvas(): void {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}

function clearMarker(): void {
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function drawMarker(payload: MarkerDrawView): void {
  resizeCanvas();
  clearMarker();
  if (!ctx || payload.points.length === 0) return;

  ctx.strokeStyle = '#ef4444';
  ctx.fillStyle = 'rgba(239, 68, 68, 0.22)';
  ctx.lineWidth = 3;

  if (payload.kind === 'drag' && payload.points.length >= 2) {
    const p0 = payload.points[0]!;
    const p1 = payload.points[1]!;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();
  }

  for (const pt of payload.points) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pt.x - 10, pt.y);
    ctx.lineTo(pt.x + 10, pt.y);
    ctx.moveTo(pt.x, pt.y - 10);
    ctx.lineTo(pt.x, pt.y + 10);
    ctx.stroke();
  }
}

window.addEventListener('resize', resizeCanvas);
resizeCanvas();

window.cuApi.onMarkerShow(drawMarker);
window.cuApi.onMarkerClear(clearMarker);
