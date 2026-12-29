import React from 'react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { Loader2 } from 'lucide-react'

export function cn(...inputs: Array<string | false | null | undefined>): string {
  return twMerge(clsx(inputs))
}

export function BrandLogo({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" className={className} aria-hidden>
      <g fill="currentColor">
        <path d="M45.272 10.576C47.366 6.924 52.634 6.924 54.728 10.576 L70.162 37.494C72.352 41.312 69.345 46.017 64.959 45.634 L35.565 43.062C31.601 42.715 29.333 38.374 31.312 34.922Z" />
        <path d="M21.055 52.811C21.812 51.49 23.219 50.675 24.742 50.675 L60.993 50.675C65.182 50.675 67.805 55.203 65.721 58.836 L47.546 90.534C46.788 91.855 45.382 92.67 43.859 92.67 L7.607 92.67C3.419 92.67 0.796 88.142 2.879 84.509Z" />
        <path d="M72.006 58.002C73.864 53.987 79.479 53.742 81.68 57.58 L97.121 84.509C99.204 88.142 96.581 92.67 92.393 92.67 L64.492 92.67C60.513 92.67 57.875 88.543 59.546 84.931Z" />
      </g>
    </svg>
  )
}

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
export type ButtonSize = 'xs' | 'sm' | 'md'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'outline', size = 'md', loading, disabled, children, ...props }, ref) => {
    const variants: Record<ButtonVariant, string> = {
      primary:
        'bg-brand text-white border border-transparent hover:bg-brand-hover shadow-xs',
      secondary:
        'bg-surface-hover text-fg border border-transparent hover:border-border-strong',
      outline:
        'bg-surface text-fg border border-border hover:bg-surface-hover hover:border-border-strong',
      ghost:
        'bg-transparent text-fg-secondary border border-transparent hover:bg-surface-hover hover:text-fg',
      danger:
        'bg-danger/10 text-danger border border-danger/25 hover:bg-danger hover:text-white hover:border-danger'
    }
    const sizes: Record<ButtonSize, string> = {
      xs: 'h-7 px-2 text-xs rounded-md gap-1',
      sm: 'h-8 px-2.5 text-xs rounded-lg gap-1.5',
      md: 'h-9 px-3.5 text-[13px] rounded-lg gap-1.5'
    }
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={cn(
          'inline-flex items-center justify-center font-medium transition-all duration-150 cursor-pointer select-none',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
          'disabled:opacity-45 disabled:pointer-events-none',
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      >
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />}
        {children}
      </button>
    )
  }
)
Button.displayName = 'Button'

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'h-9 w-full rounded-lg border border-border bg-bg px-3 text-[13px] text-fg',
      'placeholder:text-muted/75 transition-colors',
      'hover:border-border-strong focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20',
      'disabled:opacity-50 disabled:cursor-not-allowed',
      className
    )}
    {...props}
  />
))
Input.displayName = 'Input'

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full rounded-lg border border-border bg-bg px-3 py-2 text-[13px] text-fg',
      'placeholder:text-muted/75 transition-colors resize-y',
      'hover:border-border-strong focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20',
      'disabled:opacity-50 disabled:cursor-not-allowed',
      className
    )}
    {...props}
  />
))
Textarea.displayName = 'Textarea'

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'h-9 rounded-lg border border-border bg-bg px-2.5 text-[13px] text-fg transition-colors cursor-pointer',
      'hover:border-border-strong focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20',
      'disabled:opacity-50 disabled:cursor-not-allowed',
      className
    )}
    {...props}
  >
    {children}
  </select>
))
Select.displayName = 'Select'

export function Toggle({
  checked,
  onChange,
  disabled,
  id
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  id?: string
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150',
        checked ? 'bg-brand border-brand' : 'bg-surface-hover border-border-strong',
        disabled && 'opacity-45 pointer-events-none'
      )}
    >
      <span
        className={cn(
          'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform duration-150',
          checked ? 'translate-x-4' : 'translate-x-0.5'
        )}
      />
    </button>
  )
}

export type BadgeTone = 'default' | 'success' | 'warning' | 'danger' | 'info'

export function Badge({
  tone = 'default',
  dot,
  className,
  children
}: {
  tone?: BadgeTone
  dot?: boolean
  className?: string
  children: React.ReactNode
}) {
  const tones: Record<BadgeTone, string> = {
    default: 'bg-surface-hover text-fg-secondary border-border',
    success: 'bg-success/12 text-success border-success/25',
    warning: 'bg-warning/14 text-warning border-warning/25',
    danger: 'bg-danger/12 text-danger border-danger/25',
    info: 'bg-brand-soft text-brand border-brand/25'
  }
  const dots: Record<BadgeTone, string> = {
    default: 'bg-muted',
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
    info: 'bg-brand'
  }
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        tones[tone],
        className
      )}
    >
      {dot && <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', dots[tone])} />}
      {children}
    </span>
  )
}

export function Card({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('rounded-xl border border-border bg-surface', className)}>{children}</div>
  )
}

export function Field({
  label,
  help,
  required,
  htmlFor,
  className,
  children
}: {
  label: string
  help?: string
  required?: boolean
  htmlFor?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-fg-secondary">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </label>
      {children}
      {help && <p className="text-[11px] leading-relaxed text-muted">{help}</p>}
    </div>
  )
}

export function PageHeader({
  title,
  description,
  actions
}: {
  title: string
  description?: string
  actions?: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 pb-5">
      <div className="min-w-0">
        <h1 className="text-[19px] font-semibold tracking-tight text-fg">{title}</h1>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action
}: {
  icon?: React.ReactNode
  title: string
  description?: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border-strong/70 py-14 px-6 text-center">
      {icon && (
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-surface-hover text-muted">
          {icon}
        </div>
      )}
      <p className="text-sm font-medium text-fg">{title}</p>
      {description && <p className="mt-1 max-w-md text-xs text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted">
      <Loader2 className="h-4 w-4 animate-spin text-brand" />
      {label && <span>{label}</span>}
    </div>
  )
}
