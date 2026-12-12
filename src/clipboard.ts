// Copying text to the phone clipboard from inside a WebView.
//
// `navigator.clipboard` is missing or refused in some host WebViews (no secure
// context, no permission), so the old `document.execCommand('copy')` route with
// a temporary textarea stays as the fallback. Either way the caller only learns
// whether it worked, and says so on the screen.

export async function copyText(text: string): Promise<boolean> {
  if (!text.trim()) return false
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  try {
    const clipboard = (nav as Navigator | undefined)?.clipboard
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text)
      return true
    }
  } catch {
    /* refused: the textarea route below is the fallback */
  }
  try {
    if (typeof document === 'undefined') return false
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '0'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    area.remove()
    return ok
  } catch {
    return false
  }
}
