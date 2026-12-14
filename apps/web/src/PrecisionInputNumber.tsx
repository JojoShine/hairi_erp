import { InputNumber } from "antd";
import type { ComponentPropsWithRef } from "react";

export function PrecisionInputNumber<T extends string | number = string | number>({
  precision,
  onInputCapture,
  onCompositionEndCapture,
  ...props
}: ComponentPropsWithRef<typeof InputNumber<T>> & { precision: number; placeholder: string }) {
  const limitDecimals = (input: HTMLInputElement) => {
    // The form accepts plain decimals. Keep the previous text for exponent notation.
    const text = /[eE]/.test(input.value) ? input.defaultValue : input.value.replace(/。/g, ".");
    const point = text.indexOf(".");
    const limited = point < 0 ? text : text.slice(0, point + (precision > 0 ? 1 + precision : 0));
    if (limited === input.value) return;
    const start = input.selectionStart ?? limited.length;
    const end = input.selectionEnd ?? start;
    // Let React detect the edited value and update the form in the same input event.
    input.setRangeText(limited, 0, input.value.length);
    input.setSelectionRange(Math.min(start, limited.length), Math.min(end, limited.length));
  };

  return (
    <InputNumber<T>
      inputMode={precision === 0 ? "numeric" : "decimal"}
      {...props}
      precision={precision}
      onInputCapture={(event) => {
        // Ant Design applies precision on blur. Trim before its change handler sees the text.
        if (!("isComposing" in event.nativeEvent && event.nativeEvent.isComposing))
          limitDecimals(event.currentTarget);
        onInputCapture?.(event);
      }}
      onCompositionEndCapture={(event) => {
        limitDecimals(event.currentTarget);
        onCompositionEndCapture?.(event);
      }}
    />
  );
}
