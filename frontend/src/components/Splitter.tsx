export function Splitter({ label, width, min, max, reverse, onChange }: {
  label: string; width: number; min: number; max: number; reverse?: boolean; onChange: (width: number) => void;
}) {
  const direction = reverse ? -1 : 1;
  const adjust = (value: number) => onChange(Math.max(min, Math.min(max, value)));
  return <div className="splitter" role="separator" aria-label={label} aria-orientation="vertical"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} tabIndex={0}
    onKeyDown={(e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        adjust(width + (e.key === "ArrowRight" ? 16 : -16) * direction);
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        adjust(e.key === "Home" ? min : max);
      }
    }}
    onPointerDown={(e) => {
      if (e.button !== 0) return;
      const handle = e.currentTarget;
      const origin = e.clientX;
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove = (move) => adjust(width + (move.clientX - origin) * direction);
      handle.onlostpointercapture = () => { handle.onpointermove = null; };
    }} />;
}
