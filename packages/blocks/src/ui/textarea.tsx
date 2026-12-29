import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '../lib/utils'

type TextareaProps =
  | ({ asChild?: false; variant?: 'default' | 'cell' | 'line' } & React.ComponentProps<'textarea'>)
  | ({ asChild: true; children: React.ReactElement } & React.ComponentProps<'span'>)
function Textarea({ className, ...props }: TextareaProps) {
  // The printable editor needs continuous, selectable text across multiple fields.
  // Keep the editable surface inline and let the document supply its typography.
  if (props.asChild) {
    const { asChild: _asChild, ...slotProps } = props
    return (
      <Slot
        {...slotProps}
        data-slot="textarea"
        role="textbox"
        aria-multiline="true"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        className={cn('whitespace-pre-wrap focus-visible:outline-ring', className)}
      />
    )
  }
  const { asChild: _asChild, variant, ...nativeProps } = props
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:ring-destructive/40',
        variant === 'cell' &&
          'min-h-8 max-h-32 resize-none border-transparent px-2 py-1 shadow-none hover:border-input focus-visible:bg-background',
        variant === 'line' && 'min-h-9 resize-none py-1.5',
        className,
      )}
      {...nativeProps}
    />
  )
}

export { Textarea }
