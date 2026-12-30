export type PortalLink = { href: string; label: string; hint: string };

export type PortalGroup = { title: string; links: readonly PortalLink[] };

/** Every staff-home link, grouped. Hints name only this app. Nothing here sends or writes. */
export const portalGroups: readonly PortalGroup[] = [
  {
    title: "Jobs",
    links: [
      { href: "/jobs/list", label: "Job list", hint: "打开桌面工单列表。只看，不改状态。" },
      { href: "/internal/platform/schedule", label: "Schedule", hint: "打开日程。这一页不改预约。" },
      { href: "/internal/platform/contacts", label: "Contacts", hint: "打开联系人。这一页不写入。" },
      { href: "/internal/platform/drive-connect", label: "Quote Drive", hint: "打开报价文件。不发送报价。" },
      { href: "/internal/jobs", label: "Jobs", hint: "打开已存工单搜索。不新建。" },
    ],
  },
  {
    title: "Money",
    links: [
      { href: "/internal/platform/invoices", label: "Tax invoices", hint: "打开发票页。不从这里发送。" },
      { href: "/internal/platform/vouchers", label: "Vouchers", hint: "打开代金券。不从这里发出。" },
      { href: "/internal/platform/billing", label: "Billing shadow", hint: "打开账单底账。不改正式发票。" },
    ],
  },
  {
    title: "Messages & reviews",
    links: [
      { href: "/internal/sms-reply", label: "SMS reply", hint: "打开短信回复。打开本身不发送。" },
      { href: "/internal/job-sms", label: "Job SMS", hint: "打开工单短信。打开本身不发送。" },
      { href: "/internal/platform/feedback", label: "评价", hint: "打开评价记录。不发短信。" },
      { href: "/internal/platform/low-scores", label: "Low scores", hint: "打开低分记录。不发邮件。" },
    ],
  },
  {
    title: "Tools",
    links: [
      { href: "/internal/field-tools", label: "Field tools", hint: "打开现场工具。安全表和检查表在那里。" },
      { href: "/jobs/photos", label: "Photos", hint: "打开照片。不从这里上传。" },
      { href: "/internal/draw", label: "Drawings", hint: "打开图纸。不从这里保存。" },
      { href: "/internal/platform/automations", label: "Automations", hint: "打开自动化列表。不从这里运行。" },
    ],
  },
];

export const portalActions = [
  { href: "/jobs/list", label: "Open job list", hint: "打开桌面工单列表。只看，不改状态。" },
  { href: "/jobs", label: "ORO Jobs (phone)", hint: "打开手机工单。建单和预约在那里。" },
] as const;

export function portalHrefs(): string[] {
  return [...portalActions.map((item) => item.href), ...portalGroups.flatMap((group) => group.links.map((link) => link.href))];
}

/** In production Neon-only mode, link directly to the actual workflow rather than the retired preview. */
export function portalGroupsFor(neonOnly: boolean): readonly PortalGroup[] {
  if (!neonOnly) return portalGroups;
  return portalGroups.map(group => ({ ...group, links: group.links.map(link => {
    if (link.href === "/internal/platform/schedule") return { ...link, href: "/jobs/calendar", hint: "打开当前日程和预约。" };
    if (link.href === "/internal/platform/invoices") return { ...link, href: "/jobs/invoices", hint: "打开正式发票列表。" };
    return link;
  }) }));
}
