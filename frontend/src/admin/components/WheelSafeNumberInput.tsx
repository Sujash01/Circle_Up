import { forwardRef, type InputHTMLAttributes, type KeyboardEvent, type WheelEvent } from 'react';
import { cn } from '@/lib/utils';

export type WheelSafeNumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/**
 * Reusable numeric input for the Admin CRM that prevents accidental mouse-wheel
 * value changes while scrolling and blocks unintended ArrowUp/ArrowDown stepping,
 * while preserving direct typing, decimals, validation, and accessibility.
 */
export const WheelSafeNumberInput = forwardRef<HTMLInputElement, WheelSafeNumberInputProps>(
  function WheelSafeNumberInput({ className, onWheel, onKeyDown, ...props }, ref) {
    const handleWheel = (event: WheelEvent<HTMLInputElement>) => {
      if (typeof document !== 'undefined' && document.activeElement === event.currentTarget) {
        event.currentTarget.blur();
      }
      onWheel?.(event);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
      }
      onKeyDown?.(event);
    };

    return (
      <input
        ref={ref}
        type="number"
        data-wheel-safe="true"
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        className={cn(
          '[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none',
          className,
        )}
        {...props}
      />
    );
  },
);
