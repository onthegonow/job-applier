import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../lib/utils'
import type { WithText } from '../lib/i18n-props'

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
        submitted: 'bg-filled text-white shadow-xs hover:bg-filled/90',
        success: 'bg-score-high text-score-ink shadow-xs hover:bg-score-high/80',
        working: 'bg-foreground text-background shadow-xs hover:bg-foreground/85',
        arrived:
          'border border-foreground bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
        attention: 'bg-attention text-white shadow-xs hover:bg-attention/90',
        destructive: 'bg-destructive text-white shadow-xs hover:bg-destructive/90',
        outline:
          'border border-input bg-background shadow-xs hover:bg-accent hover:text-accent-foreground',
        secondary: 'bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        navigation: 'text-inherit',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        sm: 'h-8 gap-1.5 px-3 has-[>svg]:px-2.5',
        comment:
          'h-auto w-full min-w-0 flex-col items-start gap-2 p-3 text-start whitespace-normal wrap-anywhere aria-pressed:bg-accent aria-pressed:outline-2 aria-pressed:outline-primary',
        confirm: 'min-h-12 w-full px-3 py-3 whitespace-normal',
        lg: 'h-10 px-6 has-[>svg]:px-4',
        /** A notice that can be pressed: a few words, then a mark. */
        pill: "h-7 gap-1 rounded-full ps-3 pe-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        icon: 'size-9',
        'icon-sm': 'size-8',
        'icon-xs': 'size-7',
        step: 'h-auto justify-start py-2.5 px-0 text-start whitespace-normal',
        column:
          'h-8 max-w-full touch-pan-y cursor-grab gap-1 px-0 select-none active:cursor-grabbing',
        resize:
          'absolute inset-y-0 end-0 z-10 h-full w-2.5 touch-none cursor-col-resize rounded-none select-none after:h-1/2 after:w-px after:bg-input hover:after:bg-primary focus-visible:after:bg-primary data-[resizing]:after:bg-primary',
        cell: 'h-auto justify-start p-0 text-start whitespace-normal',
        inline: 'h-auto justify-start p-0 text-start whitespace-normal underline',
        /** Part of a line of text, in the type of that line. */
        words: 'inline h-auto p-0 text-start whitespace-normal underline',
        'words-xs': 'inline h-auto p-0 text-start text-xs whitespace-normal underline',
        'words-base': 'inline h-auto p-0 text-start text-base whitespace-normal underline',
        'words-xl':
          'inline h-auto p-0 text-start text-xl font-semibold whitespace-normal underline',
        tile: 'h-auto flex-col gap-2 py-6',
        row: 'h-9 justify-start gap-3 px-4',
        profile: 'h-auto justify-start gap-3 px-3 py-2',
      },
      join: {
        none: '',
        start: 'rounded-e-none',
        end: 'rounded-s-none border-s border-primary-foreground/30',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
      join: 'none',
    },
  },
)

function Button({
  className,
  variant,
  size,
  join,
  asChild = false,
  ...props
}: WithText<
  React.ComponentProps<'button'> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean
    }
>) {
  const Comp = asChild ? Slot : 'button'
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, join, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
