export function LeaveFeedbackPreview({ preview }: { preview: { sms: string; subject: string; email: string; thread?: string } }) {
  return (
    <section className="rounded-2xl border border-black px-4 py-4">
      <h2 className="text-sm font-semibold">公司评价消息（预览，不会发送）</h2>
      <p className="mt-1 text-sm">邮件会回复这单原来的线程，用公司名字署名。短信只是预览。原来的个人短信不变。</p>
      <h3 className="mt-3 text-sm font-semibold">短信（预览）</h3>
      <p className="mt-1 whitespace-pre-wrap text-base">{preview.sms}</p>
      <h3 className="mt-3 text-sm font-semibold">邮件（回复原线程）</h3>
      <p className="mt-1 text-sm font-semibold">{preview.subject}</p>
      <p className="mt-1 whitespace-pre-wrap text-base">{preview.email}</p>
      <p className="mt-2 text-sm">{preview.thread}</p>
    </section>
  );
}
