import type { ComponentProps } from 'react'
import styles from './Button.module.css'

type ButtonProps = ComponentProps<'button'> & { variant?: 'primary' | 'quiet' | 'plain' | 'outline' }

export function Button({ variant = 'quiet', type = 'button', className, ...rest }: ButtonProps) {
  const classes = [styles.button, styles[variant], className].filter(Boolean).join(' ')
  return <button type={type} className={classes} data-variant={variant} {...rest} />
}
