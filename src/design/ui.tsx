import type { LucideIcon } from "lucide-react";
import { AlertCircle, Info, X } from "lucide-react";
import { forwardRef, useEffect, useState, type ButtonHTMLAttributes, type ComponentPropsWithRef, type CSSProperties, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  size?: number;
  tone?: "plain" | "solid";
  /** Fills the glyph, as play and pause look best solid. */
  filled?: boolean;
}

export function IconButton({ icon: Icon, label, active, size = 15, tone = "plain", filled, className = "", ...rest }: IconButtonProps) {
  const look =
    tone === "solid"
      ? "bg-fg text-bg hover:scale-[1.04] active:scale-95"
      : active
        ? "text-violet hover:bg-white/5"
        : "text-muted hover:bg-white/5 hover:text-fg";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-full transition duration-150 ease-out disabled:pointer-events-none disabled:opacity-30 ${look} ${className}`}
      {...rest}
    >
      <Icon size={size} strokeWidth={tone === "solid" ? 2.2 : 1.9} fill={filled ? "currentColor" : "none"} />
    </button>
  );
}

export function Button({
  variant = "quiet",
  className = "",
  ...rest
}: ComponentPropsWithRef<"button"> & { variant?: "primary" | "quiet" | "danger" | "ghost" }) {
  const look = {
    primary: "bg-fg text-bg font-semibold hover:bg-white",
    quiet: "glass glass-hover text-fg",
    danger: "glass glass-hover text-danger",
    ghost: "text-muted hover:text-fg",
  }[variant];
  return (
    <button
      type="button"
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 text-xs transition duration-150 disabled:pointer-events-none disabled:opacity-35 ${look} ${className}`}
      {...rest}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "sm",
}: {
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  size?: "sm" | "xs";
}) {
  return (
    <div role="radiogroup" aria-label={label} className="glass flex rounded-full p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={`flex-1 rounded-full px-3 whitespace-nowrap transition-colors duration-150 ${size === "xs" ? "h-6 text-[11px]" : "h-7 text-xs"} ${
            value === option.value ? "bg-white/14 text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.18)]" : "text-muted hover:text-fg"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: ReactNode }) {
  return (
    <label className="flex items-start justify-between gap-6 py-2">
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-snug text-muted">{hint}</span>}
      </span>
      <span className="relative mt-0.5 shrink-0">
        <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
        <span className="block h-[18px] w-8 rounded-full bg-white/12 transition-colors duration-200 peer-checked:bg-violet peer-focus-visible:outline-2 peer-focus-visible:outline-violet" />
        <span className="absolute top-[3px] left-[3px] h-3 w-3 rounded-full bg-fg transition-transform duration-200 ease-out peer-checked:translate-x-[14px]" />
      </span>
    </label>
  );
}

export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: LucideIcon }>(function TextField(
  { icon: Icon, className = "", ...rest },
  ref,
) {
  return (
    <div className={`glass flex h-9 min-w-0 items-center gap-2 rounded-full px-3.5 transition-colors focus-within:ring-1 focus-within:ring-white/20 ${className}`}>
      {Icon && <Icon size={14} className="shrink-0 text-faint" />}
      <input ref={ref} spellCheck={false} className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint" {...rest} />
    </div>
  );
});

/** A one-line form: type, press Enter. */
export function QueryField({
  placeholder,
  icon,
  initial = "",
  onSubmit,
  trailing,
  busy = false,
}: {
  placeholder: string;
  icon?: LucideIcon;
  initial?: string;
  onSubmit: (value: string) => void;
  trailing?: ReactNode;
  busy?: boolean;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return (
    <form onSubmit={submit} className="flex min-w-0 items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <TextField icon={icon} value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="query-field" />
        {busy && <div className="query-lights" role="status" aria-label="Searching" />}
      </div>
      {trailing}
    </form>
  );
}

export function Notice({ tone = "error", children, onDismiss, action }: { tone?: "error" | "info"; children: ReactNode; onDismiss?: () => void; action?: ReactNode }) {
  const Icon = tone === "error" ? AlertCircle : Info;
  return (
    <div role={tone === "error" ? "alert" : "status"} className="glass enter flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed">
      <Icon size={14} className={`mt-0.5 shrink-0 ${tone === "error" ? "text-danger" : "text-ice"}`} />
      <div className="min-w-0 flex-1 text-muted [&_strong]:font-medium [&_strong]:text-fg">{children}</div>
      {action}
      {onDismiss && <IconButton icon={X} label="Dismiss" size={12} className="-my-1 h-6 w-6" onClick={onDismiss} />}
    </div>
  );
}

export function Slider({
  value,
  max,
  onChange,
  onCommit,
  label,
  disabled,
  className = "",
  step = "any",
}: {
  value: number;
  max: number;
  onChange?: (value: number) => void;
  onCommit?: (value: number) => void;
  label: string;
  disabled?: boolean;
  className?: string;
  step?: number | "any";
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? value;
  const fill = max > 0 ? `${Math.min(100, (shown / max) * 100)}%` : "0%";
  const finish = () => {
    if (dragging !== null) onCommit?.(dragging);
    setDragging(null);
  };
  return (
    <input
      type="range"
      aria-label={label}
      className={`range ${className}`}
      min={0}
      max={max || 1}
      step={step}
      value={shown}
      disabled={disabled}
      style={{ "--fill": fill } as CSSProperties}
      onChange={(e) => {
        const next = Number(e.target.value);
        setDragging(next);
        onChange?.(next);
      }}
      onPointerUp={finish}
      onKeyUp={finish}
    />
  );
}

export function Eq({ playing, className = "" }: { playing: boolean; className?: string }) {
  return (
    <span aria-hidden className={`eq ${playing ? "playing" : ""} ${className}`}>
      <i />
      <i />
      <i />
    </span>
  );
}

export function LoadingLine() {
  return <div className="loading-line" role="progressbar" aria-label="Loading" />;
}

export function formatTime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
