/**
 * Save text as a file through a temporary link.
 *
 * The object URL is revoked a little later, not right after `click()`: the
 * download starts asynchronously, and some browsers (Safari, Firefox) cancel
 * it or save an empty file when the URL is already gone.
 */
export function downloadFile(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
