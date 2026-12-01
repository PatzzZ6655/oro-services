export function LeaveFeedbackPreview({ preview }: { preview: { sms: string; subject: string; email: string } }) {
  return (
    <section className="rounded-2xl border border-black px-4 py-4">
      <h2 className="text-sm font-semibold">离开后的评价（预览，不会发送）</h2>
      <p className="mt-1 text-sm">Pat 不再另发一条短信。公司名义，不是以师傅个人发出。</p>
      <h3 className="mt-3 text-sm font-semibold">短信</h3>
      <p className="mt-1 whitespace-pre-wrap text-base">{preview.sms}</p>
      <h3 className="mt-3 text-sm font-semibold">邮件</h3>
      <p className="mt-1 text-sm font-semibold">{preview.subject}</p>
      <p className="mt-1 whitespace-pre-wrap text-base">{preview.email}</p>
    </section>
  );
}
