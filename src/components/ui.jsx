import React from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { haptic } from '../lib/haptic';

// Press: fast ease in while held, spring back on release.
const PRESS = 'transition-[background-color,color,box-shadow,transform] duration-base ease-spring active:duration-100 active:ease-out-expo active:scale-[0.98]';

export const SegmentedControl = React.memo(({ label, hint, value, onChange, options }) => {
    const wrap = options.length > 7;
    return (
        <div>
            <label className="block text-sm font-medium text-ink-muted mb-2">{label}</label>
            {hint && <p className="text-xs text-ink-muted -mt-1 mb-2">{hint}</p>}
            {/* 2×5 under duo (narrow stage); 10-col from lg where stage is wide enough */}
            <div
                data-testid={wrap ? 'rating-scale' : undefined}
                className={wrap
                    ? 'grid grid-cols-5 sm:grid-cols-10 duo:grid-cols-5 duo-lg:grid-cols-10 gap-1 rounded-xl bg-surface-100 p-1'
                    : 'flex gap-1 rounded-xl bg-surface-100 p-1'
                }
            >
                {options.map(opt => {
                    const isSelected = Number(value) === Number(opt);
                    return (
                        <button
                            key={opt}
                            type="button"
                            data-testid={wrap ? 'rating-option' : undefined}
                            onClick={() => {
                                if (isSelected) return;
                                haptic('toggle');
                                onChange(opt);
                            }}
                            className={`${wrap ? 'min-w-0' : 'flex-1'} min-h-[44px] py-2 rounded-lg text-sm font-semibold ${PRESS} tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 ${
                                isSelected
                                    ? 'bg-ink text-white shadow-sm'
                                    : 'text-ink-muted active:bg-white/70 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/70'
                            }`}
                        >
                            {opt}
                        </button>
                    );
                })}
            </div>
        </div>
    );
});

export const SessionStepper = React.memo(({ label, value, onChange, min = 0, max = 7 }) => {
    const numeric = Number(value) || 0;
    const step = (next) => {
        if (next === numeric) return;
        haptic('toggle');
        onChange(next);
    };
    return (
        <div>
            <p className="block text-sm font-medium text-ink-muted mb-2">{label}</p>
            <div className="flex items-center gap-3">
                <button
                    type="button"
                    aria-label={`Reduser ${label.toLowerCase()}`}
                    disabled={numeric <= min}
                    onClick={() => step(numeric - 1)}
                    className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border border-surface-200 bg-surface-50 text-lg font-semibold text-ink ${PRESS} disabled:cursor-not-allowed disabled:opacity-30`}
                >
                    −
                </button>
                <span className="min-w-[2rem] text-center text-2xl font-semibold tabular-nums">{numeric}</span>
                <button
                    type="button"
                    aria-label={`Øk ${label.toLowerCase()}`}
                    disabled={numeric >= max}
                    onClick={() => step(numeric + 1)}
                    className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border border-surface-200 bg-surface-50 text-lg font-semibold text-ink ${PRESS} disabled:cursor-not-allowed disabled:opacity-30`}
                >
                    +
                </button>
            </div>
        </div>
    );
});

export const PageTitle = React.memo(({ children, className = '', ...props }) => (
    <h2 className={`text-[1.7rem] leading-tight font-display text-ink ${className}`} {...props}>{children}</h2>
));

export const Skeleton = React.memo(({ className }) => (
    <div className={`bg-surface-200 animate-pulse rounded-xl ${className}`} />
));

const BADGE_VARIANTS = {
    default: 'bg-surface-200 text-ink',
    success: 'bg-success/10 text-success border border-success/20',
    warning: 'bg-warning/10 text-warning-ink border border-warning/20',
    muted: 'bg-surface-100 text-ink-muted border border-surface-200',
};

export const Badge = React.memo(({ children, variant = 'default', className = '' }) => (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg ${BADGE_VARIANTS[variant]} ${className}`}>
        {children}
    </span>
));

const BUTTON_VARIANTS = {
    primary: 'bg-ink text-white shadow-sm active:bg-ink/85 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-ink/85',
    secondary: 'bg-surface-100 text-ink active:bg-surface-200 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-200',
    ghost: 'text-ink-muted active:bg-surface-100 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-100',
    danger: 'bg-error/10 text-error active:bg-error/15 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-error/15',
};
const BUTTON_SIZES = {
    sm: 'px-3 py-1.5 text-sm',
    md: 'px-4 py-2.5 text-sm',
    lg: 'px-6 py-3.5 text-base',
};

export const Button = React.memo(({ children, variant = 'primary', size = 'md', className = '', ...props }) => (
    <button
        type="button"
        className={`min-h-11 min-w-11 font-medium rounded-full ${PRESS} flex items-center justify-center gap-2 [&>svg]:shrink-0 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
        {...props}
    >
        {children}
    </button>
));

export const IconButton = React.memo(React.forwardRef(({ children, className = '', tone = 'neutral', ...props }, ref) => {
    const toneClass = tone === 'danger'
        ? 'text-ink-faint [@media(hover:hover)_and_(pointer:fine)]:hover:text-error'
        : tone === 'accent'
            ? 'text-ink-faint [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent'
            : 'text-ink-muted [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink';
    return (
        <button
            ref={ref}
            type="button"
            className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full p-2 transition-colors touch-manipulation active:bg-surface-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-100 ${toneClass} ${className}`}
            {...props}
        >
            {children}
        </button>
    );
}));

export const Card = React.memo(React.forwardRef(({ children, className = "", interactive = false, onKeyDown, ...props }, ref) => (
    <div
        ref={ref}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        onKeyDown={interactive ? (event) => {
            if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                event.currentTarget.click();
            }
            onKeyDown?.(event);
        } : onKeyDown}
        className={`surface-card rounded-xl border border-surface-200 ${interactive ? 'surface-card-interactive [@media(hover:hover)_and_(pointer:fine)]:hover:border-surface-300 active:bg-surface-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent' : ''} ${className}`}
        {...props}
    >
        {children}
    </div>
)));

export const InputLabel = React.memo(({ children }) => (
    <label className="block text-sm font-medium text-ink-muted mb-2">{children}</label>
));

// Felles utseende for tekstfelt, tekstområder og nedtrekkslister.
const FIELD_BASE = 'block min-w-0 w-full max-w-full bg-surface-50 border rounded-xl outline-none transition-[border-color,box-shadow] focus:ring-2 focus:ring-accent focus:border-accent text-base font-medium placeholder-ink-faint disabled:opacity-50';

const FieldMessage = ({ id, error, hint }) => {
    const messageId = id ? `${id}-message` : undefined;
    if (error) return <p id={messageId} role="alert" className="text-error text-xs mt-1.5">{error}</p>;
    if (hint) return <p id={messageId} className="text-xs text-ink-muted mt-1.5">{hint}</p>;
    return null;
};

export const TextField = React.memo(React.forwardRef(({
    label,
    icon: Icon,
    className = '',
    inputClassName = '',
    error,
    hint,
    id,
    ...props
}, ref) => (
    <div className={`text-field min-w-0 ${className}`}>
        {label && <label htmlFor={id} className="block text-sm font-medium text-ink-muted mb-2">{label}</label>}
        <div className="relative min-w-0">
            {Icon && <Icon className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted" size={18} />}
            <input
                id={id}
                ref={ref}
                className={`${FIELD_BASE} ${Icon ? 'pl-12 pr-4' : 'px-4'} py-3.5 ${error ? 'border-error/40' : 'border-surface-200'} ${inputClassName}`}
                aria-invalid={error ? true : undefined}
                aria-describedby={id && (error || hint) ? `${id}-message` : undefined}
                {...props}
            />
        </div>
        <FieldMessage id={id} error={error} hint={hint} />
    </div>
)));

export const TextArea = React.memo(React.forwardRef(({
    label,
    className = '',
    inputClassName = '',
    error,
    hint,
    id,
    ...props
}, ref) => (
    <div className={`min-w-0 ${className}`}>
        {label && <label htmlFor={id} className="block text-sm font-medium text-ink-muted mb-2">{label}</label>}
        <textarea
            id={id}
            ref={ref}
            className={`${FIELD_BASE} block px-4 py-3.5 resize-none ${error ? 'border-error/40' : 'border-surface-200'} ${inputClassName}`}
            aria-invalid={error ? true : undefined}
            aria-describedby={id && (error || hint) ? `${id}-message` : undefined}
            {...props}
        />
        <FieldMessage id={id} error={error} hint={hint} />
    </div>
)));

export const EmptyState = React.memo(({ icon: Icon, title, description, action }) => (
    <div className="text-center py-12 px-6">
        {Icon && (
            <div className="w-14 h-14 bg-surface-100 rounded-xl flex items-center justify-center text-ink-muted mx-auto mb-4">
                <Icon size={24} />
            </div>
        )}
        <p className="text-base font-semibold text-ink mb-1">{title}</p>
        {description && <p className="text-ink-muted text-sm">{description}</p>}
        {action && <div className="mt-6 flex justify-center">{action}</div>}
    </div>
));

export const ToggleGroup = React.memo(({ options, value, onChange, className = '' }) => (
    <div className={`flex gap-1.5 items-center rounded-xl border border-surface-200/80 bg-surface-100 p-1 ${className}`} role="group">
        {options.map((option) => {
            const isSelected = value === option.value;
            return (
                <button
                    key={option.value}
                    type="button"
                    onClick={() => {
                        if (isSelected) return;
                        haptic('tap');
                        onChange(option.value);
                    }}
                    aria-pressed={isSelected}
                    className={`flex-1 min-h-11 px-3 py-2 text-sm font-medium rounded-lg ${PRESS} whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 ${isSelected ? 'bg-ink text-white shadow-sm' : 'text-ink-muted active:bg-white/70 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white/70 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink'}`}
                >
                    {option.label}
                </button>
            );
        })}
    </div>
));

let selectFieldCounter = 0;
export const SelectField = React.memo(({
    label,
    value,
    onChange,
    options,
    id: providedId,
    displayLabels = {},
    className = '',
    selectClassName = '',
    ...props
}) => {
    const [autoId] = React.useState(() => providedId || `select-field-${++selectFieldCounter}`);
    return (
        <div className={`min-w-0 ${className}`}>
            {label && <label htmlFor={autoId} className="block text-sm font-medium text-ink-muted mb-2">{label}</label>}
            <div className="relative">
                <select
                    id={autoId}
                    value={value}
                    onChange={onChange}
                    className={`min-w-0 w-full p-3.5 pr-10 bg-surface-50 border border-surface-200 rounded-xl appearance-none focus:ring-2 focus:ring-accent focus:border-accent outline-none font-medium cursor-pointer ${selectClassName}`}
                    {...props}
                >
                    {options.map(opt => <option key={opt} value={opt}>{displayLabels[opt] || opt}</option>)}
                </select>
                <CaretDown className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none" size={18} />
            </div>
        </div>
    );
});
