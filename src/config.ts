// 観測地点の設定。ほかの場所で鳴らしたいときは、ここだけを書き換える。
// 大阪市西区役所（新町四丁目）の位置。OpenStreetMap（Nominatim）で確認（2026-12-05）。
// ※ Open-Meteo の地名検索には「大阪市西区」が登録されていなかったため。
export const LOCATION = {
  name: '大阪市西区',
  latitude: 34.6764,
  longitude: 135.486,
  timezone: 'Asia/Tokyo',
} as const;
