import { ButtonHTMLAttributes, forwardRef } from 'react';

export interface SwitchProps
    extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role' | 'aria-checked' | 'children'> {
    checked: boolean;
    onChange: (checked: boolean) => void;
    /** A switch has no text of its own: give it `aria-label` or `aria-labelledby`. */
    'aria-label'?: string;
}

/** On/off switch (role=switch). Ink when on, never honey: being on is not a request for attention. */
const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
    { checked, onChange, className, type, disabled, onClick, ...rest },
    ref,
) {
    const classes = ['ui-switch'];
    if (className) classes.push(className);
    return (
        <button
            ref={ref}
            type={type ?? 'button'}
            role="switch"
            aria-checked={checked}
            className={classes.join(' ')}
            disabled={disabled}
            onClick={(event) => {
                onClick?.(event);
                if (!event.defaultPrevented) onChange(!checked);
            }}
            {...rest}
        />
    );
});

export default Switch;
