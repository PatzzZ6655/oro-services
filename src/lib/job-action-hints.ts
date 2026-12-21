/**
 * What each Jobs button does in this app.
 * Hints name only our own writes and sends. Calendar writes stay off.
 * Real invoice email stays off.
 */
export const actionHints = {
  sendIntro: "发出介绍邮件给租客",
  skipIntro: "跳过：不发介绍邮件，记为已跳过",
  openSms: "只打开短信稿，不代发",
  markSmsSent: "记下已发短信并改状态。不代发短信",
  skipSms: "跳过：不发短信，不改状态",
  openBook: "去填预约时间。打开本身不保存",
  bookConfirm: "记下时间。写入日历并发送预约邮件。",
  bookCancel: "取消预约。从日历删除。不发邮件。",
  visitFor: "测试按选择发信不抄送。真实等开关。",
  visitForLive: "按选择发信。测试不抄送。真实发给所选对象。",
  visitForNeighbour: "只发这次填写的邮箱。测试不抄送。",
  visitForNone: "这次不发日程邮件。",
  visitNotify: "测试不看这个勾。真实工单等开关。",
  visitNotifyLive: "测试不看这个勾。真实工单勾上才发。",
  visitNeighbourEmail: "只用于这次上门的邮件。租客仍只记在工单上。",
  visitMentionTenant: "勾上才加一句提到租客。不改租客联系人。",
  skipBook: "跳过：不预约。Quote first 会改为 Quoting",
  openQuote: "打开报价。打开本身不发送",
  quoteAccept: "记下报价已接受。不发邮件",
  quoteUndo: "取消已接受。不发邮件",
  quoteVariation: "另存一份变更报价。不发邮件",
  flourishQuote: "确认后另存 Flourish 报价。只用测试号。",
  flourishQuoteReal: "确认后另存 Flourish 报价。使用正式号。",
  variationExport: "导出已有变更的 PDF。只限测试工单。",
  variationExportReal: "导出已有变更的 PDF。真实工单可用。",
  variationMove: "确认后归档变更 PDF。只限测试工单。",
  variationMoveReal: "确认后归档变更 PDF。真实工单可用。",
  aftercareQuote: "确认后另存售后报价。只限测试工单。",
  aftercareQuoteReal: "确认后另存售后报价。真实工单可用。",
  aftercareSend: "确认后导出售后 PDF。只限测试工单。",
  aftercareSendReal: "确认后导出售后 PDF。真实工单可用。",
  aftercareMove: "确认后归档已批售后。只限测试工单。",
  aftercareMoveReal: "确认后归档已批售后。真实工单可用。",
  aftercareTicket: "确认后另存售后工单。只限测试工单。",
  aftercareTicketReal: "确认后另存售后工单。真实工单可用。",
  aftercareTicketSend: "确认后导出工单 PDF。只限测试工单。",
  aftercareTicketSendReal: "确认后导出工单 PDF。真实工单可用。",
  aftercareExpire: "确认后标记售后到期。只限测试工单。",
  aftercareExpireReal: "确认后标记售后到期。真实工单可用。",
  quoteUpdate: "用文档金额更新报价。不发邮件",
  quoteMarkSent: "只把报价记为已发，不发邮件",
  quoteImport: "从已存邮件读出报价。确认后才保存，不发送。",
  deskStatus: "只筛选这一屏的工单。不改状态。",
  deskQuick: "只按今天、本周、待开票、逾期或取钥匙筛选。",
  deskPanel: "打开这一单。关闭不改工单。",
  keptTypedName: "本单用你填的名字。同号旧联系人不改。",
  deskSchedule: "打开这一单的约时间页。不自动发通知。",
  deskCopyJob: "打开新建工单，地址、租客和中介已填好。不改这一单。",
  phoneOpenJob: "打开这一单的工单页。不改报价、发票或状态。",
  phoneDeskWork: "报价、发票和改状态请在电脑上操作。",
  calendarBadge: "从主屏幕打开后，图标显示今天几号。",
  calendarRefresh: "重新读取日历",
  calendarHold: "长按或右键工单打开快捷菜单",
  calendarNavigate: "打开地图导航这一单地址",
  calendarCopy: "复制这一单的地址",
  calendarCall: "打开电话拨打这一单联系人",
  calendarSms: "打开短信稿，不代发",
  calendarPhotoBefore: "打开这一单的施工前拍照",
  calendarPhotoAfter: "打开这一单的施工后拍照",
  reminderSave: "保存到日历，不会通知任何人。",
  reminderDelete: "从日历删除。不会通知任何人。",
  slotRemind: "只在日历上记下。不改工单，不发邮件。",
  slotBook: "第一次约时间。通知租客，并抄送中介。",
  slotBookSilent: "这次才是第一次通知。通知租客，并抄送中介。",
  slotChange: "改到这个时间。只通知租客。原来的时间作废。",
  slotAdd: "另加一次上门。只通知租客。",
  copyOwn: "单独一单。不挂在原来的工单下面。",
  copyChild: "新单挂在这一单下面。原来的工单不改。",
  muteConfirm: "只停这一次提醒。不改工单，不改发票。",
  contactsPreview: "只预览将建的联系人。不写入。",
  contactsSync: "只新建预览里会新建的人，写回 ID。不改已有。",
  quoteEmail: "准备报价邮件，点发送才发出",
  invoiceUpdate: "用文档更新发票 PDF。不发邮件",
  stageAmounts: "分期金额未能预填。可在文档里改。",
  quoteFormal: "生成正式报价文件，还不发送",
  openDepart: "去记录出发。打开本身不保存",
  depart: "记下出发时间。不自动发短信",
  departRepair: "记下出发，状态改为 In Progress",
  departQuote: "记下出发，状态改为 Quoting",
  openLeave: "去填写离场。打开本身不保存",
  leaveReturn: "记下还要再来，本单不结束",
  leaveComplete: "结束本单。完工邮件会发出或先排队",
  leaveSubmit: "提交离场记录",
  leaveSkipInvoice: "跳过：不开发票",
  openInvoice: "打开发票向导，还不发送",
  invoicePrepare: "打开邮件预览，还不发送",
  invoiceSend: "真实工单不发。测试只发测试邮箱",
  invoicePaid: "记下已付，并改工单状态",
  invoiceUndoPaid: "取消已付，工单状态改回",
  invoiceReminder: "只预览这封催款信。本系统不从这里发送。",
  statusSave: "只改成所选状态，不发短信或邮件",
  catchUpSave: "跳过只记一笔，不发送。补做只打开那一步。",
  catchDepartDo: "现在记下出发。短信只打开，不代发。",
  catchDepartSkip: "出发记为跳过。不发短信。",
  catchPhotoGo: "打开这一单的拍照。不发送。",
  catchPhotoSkip: "拍照记为跳过。不发送。",
  catchStepDo: "打开这一步。打开本身不发送。",
  catchStepSkip: "这一步记为跳过。不发送。",
  leaveSwitch: "选错了就换成别的活儿",
  leaveSkipSms: "出发记为跳过，打开这单的完工短信。不代发。",
  smsSkipLeave: "出发记为跳过，换成完工短信。不代发。",
  confirmChase: "只把状态推进到下一步，不发短信",
  neighbour: "只记录联系邻居的进度",
  vacant: "只记下空置、要取钥匙",
  keyEmail: "确认后发取钥匙邮件。测试只发测试邮箱。",
  neighbourEmail: "确认后发邻居邮件。测试只发测试邮箱。",
  addContact: "只保存这个联系人",
  textJob: "只打开短信稿，不代发",
  clearForm: "只清空本页草稿，不建单、不发送",
  continueNewJob: "只进入下一步，还不建单",
  createJob: "新建工单，状态为 New Work Order。不发邮件",
  situationTenant: "按租客联系。提交时才生效",
  situationVacant: "空置取钥匙。提交时才生效",
  situationLandlord: "联系房东。提交时才生效",
  situationEmergency: "紧急：不发介绍邮件，改走短信",
  jobTypeQuote: "走报价。提交后才改状态",
  jobTypeDirect: "不走报价。空置才改为取钥匙",
  linkNew: "单独新单。不复制其他工单",
  linkCombine: "并入旧单。复制地址、租客、物业一次",
  accessTenant: "按租客联系。提交时才生效",
  accessVacant: "空置取钥匙。提交后改状态",
  accessLandlord: "联系房东。提交时才生效",
  neighbourTick: "记下有邻居。工单页会出现这一步",
  childIntro: "默认不发。勾上才发介绍邮件",
  childSms: "默认不发。勾上才发预约短信",
  deskConfirm: "确认后才改这一单。本系统不发邮件。",
  deskDelete: "确认后从列表去掉这一单。不发邮件。",
  deskInvoice: "确认后在这里开税票草稿。手机草稿不会带进来。",
  deskQuote: "确认后另存正式报价文档。本系统不发报价邮件。",
  deskUpdate: "确认后按文档重做 PDF。不发邮件。",
  deskEmail: "打开邮件稿。确认前不会发出。",
  invoiceOutside: "只记为已发。不发邮件。",
  fenceAgain: "确认后另存一份围栏模板。旧文档留在云盘。",
  quoteNeedText: "还差：Description（报价内容）",
  quoteNeedAmount: "还差：Amount ex GST（只填数字，如 300.00）",
  quoteBadAmount: "Amount ex GST 只能填数字，如 300.00",
  quoteCreateOff: "系统暂未开放创建正式报价",
  quoteDraftNeed: "先在 Description 或 Notes 写点内容",
  quoteDraftDone: "AI 已填入 Description，请检查后填写金额",
  keysChip: "去安排取钥匙。打开本身不保存",
  neighbourChip: "去记邻居。打开本身不保存",
} as const;

export type ActionHintId = keyof typeof actionHints;

const stepHints: Record<string, ActionHintId> = {
  intro: "sendIntro",
  sms: "openSms",
  book: "openBook",
  quote: "openQuote",
  depart: "openDepart",
  leave: "openLeave",
  invoice: "openInvoice",
  completion: "leaveComplete",
  keys: "keysChip",
  neighbour: "neighbourChip",
};

export const keyEmailLabel = "发送取钥匙邮件";
export const keyEmailConfirmText = "确认发给物业经理？测试只发测试邮箱。";
export const keyEmailForceText = "这封已发过。勾上才再发一次。";
export const neighbourEmailLabel = "发送邻居邮件";
export const neighbourEmailConfirmText = "确认发给这位邻居？测试只发测试邮箱。";

export const contactsSaveLabel = "保存到 Google 通讯录";

/** No contacts grant is stored. */
export const contactsAccountMissing = "未连接";

/** A grant row exists, but neither the stored email nor Google profile returned an address. */
export const contactsAccountConnected = "已连接";

export function contactsAccountLine(email: string): string {
  return `Google 通讯录账号：${email.trim()}`;
}

export function contactsSaveConfirm(count: number): string {
  return `将新建 ${count} 个联系人。已有的不会改。`;
}

export function contactsSaveProgress(done: number, total: number): string {
  return `正在保存 ${done}/${total}`;
}

export function contactsPreviewText(row: { outcome: string; duplicate?: string; duplicateWhere?: string }): string {
  if (row.outcome === "would-create") return "Ready to save";
  if (row.outcome === "already-saved") return "Already saved";
  if (row.outcome === "no-phone") return row.duplicate === "email" ? "No mobile, email already saved" : "No mobile";
  if (row.outcome === "duplicate") {
    const match = row.duplicate === "both" ? "same phone and email" : row.duplicate === "phone" ? "same phone" : row.duplicate === "email" ? "same email" : "already listed";
    const where = row.duplicateWhere === "both" ? "Google and Notion" : row.duplicateWhere === "google" ? "Google" : row.duplicateWhere === "notion" ? "Notion" : "contacts";
    return `Duplicate, ${match} in ${where}`;
  }
  return row.outcome;
}

export function contactsRowText(row: { result: string; detail: string; status?: number }): string {
  if (row.result === "created") return "Saved to Google Contacts";
  if (row.result === "skipped" && row.detail === "duplicate") return "Skipped, already in contacts";
  if (row.result === "skipped") return "Skipped";
  const status = row.status ? ` ${row.status}` : "";
  return `Could not save${status}${row.detail ? ` ${row.detail}` : ""}`;
}

export function actionHint(id: ActionHintId): string {
  return actionHints[id];
}

/** Grey line under Confirm on the booking panel. TEST jobs and real jobs differ. */
export function bookingSaveHint(input: { kind: "confirm" | "cancel"; testJob: boolean; calendar: boolean; mail: boolean }): string {
  if (input.kind === "cancel") {
    if (input.testJob && input.calendar && input.mail) return "测试工单：从日历删除，可发测试信。";
    if (input.testJob && input.calendar) return "测试工单：从日历删除。不发邮件。";
    if (input.testJob && input.mail) return "测试工单：取消预约。可发测试信。";
    if (input.testJob) return "测试工单：取消预约。不写日历，不发信。";
    if (input.calendar) return actionHints.bookCancel;
    return "取消预约。不写日历，不发邮件。";
  }
  if (input.testJob && input.calendar && input.mail) return "测试工单：写入日历，只发测试邮箱。";
  if (input.testJob && input.calendar) return "测试工单：写入日历。不发邮件。";
  if (input.testJob && input.mail) return "测试工单：不写日历。只发测试邮箱。";
  if (input.testJob) return "测试工单：记下时间。不写日历，不发信。";
  if (input.calendar && input.mail) return actionHints.bookConfirm;
  if (input.calendar) return "记下时间。写入日历。不发邮件。";
  if (input.mail) return "记下时间。不写日历。发送预约邮件。";
  return "记下时间。不写日历，不发邮件。";
}

export function stepActionHint(stepId: string): string {
  const id = stepHints[stepId];
  return id ? actionHints[id] : "";
}

export const catchUpDoLabel = "补做";
export const backwardAsk = "相应的 steps 要重新做，还是只改状态？";
export const backwardRedoLabel = "steps 也重做";
export const backwardKeepLabel = "只改状态";
export const keptStepLabel = "保留";
export const redoSkipLabel = "跳过";
export const redoEditLabel = "编辑";
export const redoSendLabel = "发送";
export const redoSkippedNote = "已跳过，没有发送。";
export const redoSmsNote = "Messages opens with this text. It is sent only if you send it there.";
export const redoSentNote = "已按你的选择发送。";
export const deskWorkLabel = "Work";
export const catchLeaveTitle = "出发还没记";
export const catchDepartDoLabel = "补做出发";
export const catchDepartSkipLabel = "跳过，不发短信";
export const catchPhotoTitle = "现场照片还没拍";
export const catchPhotoGoLabel = "去拍照";
export const catchPhotoSkipLabel = "跳过";
export const catchEarlyTitle = "前面的步骤还没记";
export const leaveSwitchLabel = "换一单";
export const leaveSkipSmsLabel = "跳过出发，去发完工短信";
export const smsSkipLeaveLabel = "跳过出发，去完工";
export const smsBackDepartLabel = "← 回到出发短信";
export const todoLeaveLabel = "Leave · 完工";
export const todoDepartLabel = "记出发 / 完工";
export const calendarBadgeLabel = "开启角标日期";

/** Short line under the SMS job: what is already recorded today. */
export function departStepLine(step: { depart: "none" | "recorded" | "skipped"; departTime: string; leave: "none" | "recorded" }): string {
  const depart = step.depart === "skipped" ? "出发：已跳过" : step.depart === "recorded" ? `出发：已记${step.departTime ? ` ${step.departTime}` : ""}` : "出发：未记";
  const leave = step.leave === "recorded" ? "完工：已记" : "完工：未记";
  return `${depart} · ${leave}`;
}

export const deskSortStatusLabel = "按状态";
export const deskSortEditedLabel = "最近更新";
export const deskSortScheduledLabel = "预约时间";
export const deskSortHint = "同一状态里保持现在的顺序。没填预约的排在最后。";
export const fenceRegenLabel = "重新用 Fence 模板生成";
export const deskConfirmYes = "确定";
export const deskConfirmNo = "取消";
export const deskBusyLabel = "处理中…";
export const deskDeleteHint = "确认后从列表去掉这一单。不发邮件。";
export function deskConfirmAsk(label: string): string {
  return `确定要执行「${label}」吗？`;
}
export const deskBookLabel = "约时间";
export const deskChangeTimeLabel = "改时间";
export const copyJobLabel = "用这单建新工单";
export const quoteImportEmptyLabel = "无可引用的相关email";
export const copyOwnLabel = "独立一单";
export const copyChildLabel = "挂在原单下面";
