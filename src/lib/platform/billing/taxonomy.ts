/** taxonomy awaiting Pat's approval. Two levels: trade, then the specific work. Nothing here is approved. */
export type ProposedJobType = {
  id: string;
  trade: string;
  labelEn: string;
  labelZh: string;
  sort: number;
  keywords: string[];
};

export const proposedJobTypes: readonly ProposedJobType[] = [
  { id: "plumbing-hot-water", trade: "Plumbing", labelEn: "Hot water system install", labelZh: "热水系统安装", sort: 10, keywords: ["hot water", "hws"] },
  { id: "plumbing-blocked-drain", trade: "Plumbing", labelEn: "Blocked drain", labelZh: "堵塞排水", sort: 20, keywords: ["blocked drain", "blockage"] },
  { id: "plumbing-toilet", trade: "Plumbing", labelEn: "Toilet repair", labelZh: "马桶维修", sort: 30, keywords: ["toilet", "cistern"] },
  { id: "plumbing-tap", trade: "Plumbing", labelEn: "Tap or mixer", labelZh: "水龙头", sort: 40, keywords: ["tap", "mixer"] },
  { id: "plumbing-leak", trade: "Plumbing", labelEn: "Leak repair", labelZh: "漏水维修", sort: 50, keywords: ["leak", "leaking"] },
  { id: "plumbing-gas", trade: "Plumbing", labelEn: "Gas appliance", labelZh: "燃气设备", sort: 60, keywords: ["gas heater", "gas cooktop"] },
  { id: "building-roof", trade: "Building", labelEn: "Roof repair", labelZh: "屋顶维修", sort: 70, keywords: ["roof", "gutter"] },
  { id: "building-deck", trade: "Building", labelEn: "Deck repair", labelZh: "露台维修", sort: 80, keywords: ["deck", "decking"] },
  { id: "building-fence", trade: "Building", labelEn: "Fence repair", labelZh: "围栏维修", sort: 90, keywords: ["fence", "fencing"] },
  { id: "building-plaster", trade: "Building", labelEn: "Plaster repair", labelZh: "墙面修补", sort: 100, keywords: ["plaster", "gyprock"] },
  { id: "building-paint", trade: "Building", labelEn: "Painting", labelZh: "油漆", sort: 110, keywords: ["paint", "painting"] },
  { id: "building-door", trade: "Building", labelEn: "Door repair", labelZh: "门维修", sort: 120, keywords: ["door", "lock"] },
  { id: "building-general", trade: "Building", labelEn: "General repair", labelZh: "一般维修", sort: 130, keywords: ["general repair", "handyman"] },
];
