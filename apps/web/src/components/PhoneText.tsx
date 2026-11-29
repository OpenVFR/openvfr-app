/**
 * PhoneText -- a remark text with its phone numbers as tel: links.
 * Plain text when there is no number.
 */
import { splitPhoneNumbers } from '@open-vfr/shared/phoneTextSegments'

export default function PhoneText({ text }: { text: string }) {
  const segs = splitPhoneNumbers(text)
  if (!segs.some(s => s.kind === 'phone')) return <>{text}</>
  return (
    <>
      {segs.map((s, i) =>
        s.kind === 'phone' ? <a key={i} href={`tel:${s.tel}`}>{s.text}</a> : <span key={i}>{s.text}</span>,
      )}
    </>
  )
}
