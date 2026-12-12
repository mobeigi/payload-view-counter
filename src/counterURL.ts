export function counterURL(apiBase: string, collection: string, id: number | string, counter: string, locale?: string) {
  const target = [collection, String(id), 'view-counter', counter].map(encodeURIComponent).join('/')
  const query = locale ? `?${new URLSearchParams({ locale })}` : ''
  return `${apiBase.replace(/\/+$/, '')}/${target}/${query}`
}
