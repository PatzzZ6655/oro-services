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
  bookConfirm: "记下预约时间。不写日历，不自动发邮件",
  bookCancel: "取消这次预约。不写日历，不自动发邮件",
  skipBook: "跳过：不预约。Quote first 会改为 Quoting",
  openQuote: "打开报价。打开本身不发送",
  quoteAccept: "记下报价已接受。不发邮件",
  quoteUndo: "取消已接受。不发邮件",
  quoteVariation: "另存一份变更报价。不发邮件",
  quoteUpdate: "用文档金额更新报价。不发邮件",
  quoteMarkSent: "只把报价记为已发，不发邮件",
  quoteEmail: "准备报价邮件，点发送才发出",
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
  invoiceReminder: "真实工单不从这里催款",
  statusSave: "只改成所选状态，不发短信或邮件",
  confirmChase: "只把状态推进到下一步，不发短信",
  neighbour: "只记录联系邻居的进度",
  vacant: "只记下空置、要取钥匙",
  keyEmail: "发取钥匙邮件",
  addContact: "只保存这个联系人",
  textJob: "只打开短信稿，不代发",
  clearForm: "只清空本页草稿，不建单、不发送",
  continueNewJob: "只进入下一步，还不建单",
  createJob: "新建工单，状态为 New Work Order。不发邮件",
  situationTenant: "按租客联系。提交时才生效",
  situationVacant: "空置取钥匙。提交时才生效",
  situationLandlord: "联系房东。提交时才生效",
  situationEmergency: "紧急：不发介绍邮件，改走短信",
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
};

export function actionHint(id: ActionHintId): string {
  return actionHints[id];
}

export function stepActionHint(stepId: string): string {
  const id = stepHints[stepId];
  return id ? actionHints[id] : "";
}
