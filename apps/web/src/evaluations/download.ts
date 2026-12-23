/** The name the server gave the file, from `filename*=UTF-8''...`. */
function fileName(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename\*=UTF-8''([^;]+)/i)
  if (!match?.[1]) return fallback
  try {
    return decodeURIComponent(match[1])
  } catch {
    return fallback
  }
}

/** Any PDF the API makes, saved under the name it gives, its refusal as an Error. */
export async function downloadPdf(source: string, fallbackName: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(source, { credentials: 'same-origin' })
  } catch {
    throw new Error('The portal could not reach the server. Check your connection and try again.')
  }
  if (!response.ok) {
    let detail = 'The PDF could not be made. Try again in a moment.'
    try {
      const body = (await response.json()) as { detail?: unknown }
      if (typeof body.detail === 'string' && body.detail.trim()) detail = body.detail
    } catch {
      // No body to read: keep the sentence above.
    }
    throw new Error(detail)
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName(response.headers.get('content-disposition'), fallbackName)
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
