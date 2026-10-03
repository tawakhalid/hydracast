import { CheckIcon } from '../icons'

/** A tick box with a title and, under it, what ticking it does. */
export default function Check({
  checked,
  onChange,
  title,
  description
}: {
  checked: boolean
  onChange: (v: boolean) => void
  title: string
  description?: string
}) {
  return (
    <div className="check" onClick={() => onChange(!checked)}>
      <div className={`checkbox ${checked ? 'on' : ''}`}>{checked && <CheckIcon size={12} />}</div>
      <div className="check-text">
        <div className="t">{title}</div>
        {description && <div className="d">{description}</div>}
      </div>
    </div>
  )
}
