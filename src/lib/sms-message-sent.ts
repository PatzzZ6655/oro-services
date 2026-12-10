export function messageSentLabel(language: "en" | "zh"): string {
  return language === "zh" ? "✓ 消息已发" : "✓ Message sent";
}
