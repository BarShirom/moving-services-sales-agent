// Topics describe questions for the owner. They are never billable work or a price policy.
// Keep the vocabulary finite so neither model-generated labels nor raw messages enter owner notes.
const services = [
  ['אריזה', /(?:^|\s)[ובלמהכ]?ה?(?:אריז(?:ה|ת|ות)|לארוז|תארזו|אורזים|אורזות)(?!\p{L})/u],
  ['פריקת ארגזים', /פריקת (?:ה)?(?:ארגזים|קרטונים)|(?:לפרוק|פותחים|לפתוח|פורקים) (?:את )?ה?(?:ארגזים|קרטונים)|(?:אריזה ופריקה|פריקה ואריזה)/u],
  ['ניתוק', /(?:ניתוק|לנתק|מנתק|תנתקו)/u],
  ['חיבור', /(?:חיבור|לחבר|מחבר|תחברו)/u],
  ['פירוק', /(?:פירוק|לפרק|מפרק|תפרקו)/u],
  ['הרכבה', /(?:הרכב[הת]|להרכיב|מרכיב|תרכיבו)/u],
  ['מנוף', /מנוף|מנופים/u],
  ['אחסון', /אחסון|לאחסן|מאחסנ/u],
  ['ביטוח', /ביטוח/u],
  ['התקנה', /התקנ[הת]|מתקינ|להתקין/u],
  ['ניקיון', /ניקוי|ניקיון|לנקות/u],
  ['קידוח', /קידוח|לקדוח/u],
  ['הובלת פסנתר', /פסנתר/u],
] as const;

export type ServiceTopic = typeof services[number][0];

export function serviceTopicsIn(clause: string): ServiceTopic[] {
  return services.filter(([, pattern]) => pattern.test(clause)).map(([topic]) => topic);
}

export function topicList(topics: readonly ServiceTopic[]) {
  return topics.length > 1 ? topics.slice(0, -1).join(', ') + ' ו' + topics.at(-1) : topics[0];
}
