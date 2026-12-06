export function NoticeBanner({ level, text }: { level: string; text: string }) {
  return (
    <div className={`notice notice-${level}`} role={level === 'error' ? 'alert' : 'status'}>
      <span className="notice-level">{level}</span> {text}
    </div>
  )
}
