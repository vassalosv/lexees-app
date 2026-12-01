// Small form primitives shared by Settings pages and the Library filters.

export function Field({ label, hint, htmlFor, children }) {
  return (
    <div className="field">
      {label && (htmlFor
        ? <label className="field-label" htmlFor={htmlFor}>{label}</label>
        : <span className="field-label">{label}</span>)}
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled = false }) {
  return (
    <span className="toggle">
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={Boolean(checked)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle-track" />
      <span className="toggle-thumb" />
    </span>
  );
}

// Segmented single-choice control. options: [{ value, label }].
export function Pills({ value, options, onChange, label }) {
  return (
    <div className="row" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="pill"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ToggleRow({ title, hint, checked, onChange, disabled }) {
  return (
    <div className="toggle-row">
      <div>
        <div className="title">{title}</div>
        {hint && <div className="field-hint">{hint}</div>}
      </div>
      <Toggle checked={checked} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );
}
