import { useEffect, useState } from 'react'
import { Button } from '@cloudflare/kumo'
import { MoonIcon, SunIcon } from '@phosphor-icons/react'

const STORAGE_KEY = 'video-fixer-theme'

/** Runs in <head> before first paint so a stored dark theme never flashes light. */
export const THEME_INIT_SCRIPT = `try{document.documentElement.dataset.mode=localStorage.getItem('${STORAGE_KEY}')==='dark'?'dark':'light'}catch{document.documentElement.dataset.mode='light'}`

export function ThemeToggle() {
  const [mode, setMode] = useState<'light' | 'dark'>('light')

  useEffect(() => {
    if (document.documentElement.dataset.mode === 'dark') setMode('dark')
  }, [])

  const next = mode === 'dark' ? 'light' : 'dark'
  const toggle = () => {
    document.documentElement.dataset.mode = next
    setMode(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Storage can be blocked; the theme still applies to this visit.
    }
  }

  return (
    <Button
      variant="ghost"
      shape="square"
      icon={mode === 'dark' ? SunIcon : MoonIcon}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={toggle}
    />
  )
}
