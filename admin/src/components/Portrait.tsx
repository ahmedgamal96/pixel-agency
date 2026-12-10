import { useEffect, useRef } from "react";
import type { Employee } from "../api/types";

type Draw = (context: CanvasRenderingContext2D, look: Employee["look"], pose: string, dir: string, frame: number, x: number, y: number, scale: number, color?: string) => void;
export default function Portrait({ employee }: { employee: Employee }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext("2d");
    const draw = (window as Window & { POSmooth?: { drawPerson?: Draw } }).POSmooth?.drawPerson;
    if (!canvas || !ctx || !draw) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    draw(ctx, employee.look, "stand", "down", 0, 22, 19, 1.6, employee.color);
  }, [employee.look, employee.color]);
  return <canvas className="portrait" ref={ref} width="96" height="96" aria-hidden="true" />;
}
