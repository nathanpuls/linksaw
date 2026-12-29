// Add a destination here; $ is replaced by an encoded query. No network
// requests occur until the user deliberately activates a search.
export const SEARCHES = Object.freeze({
  Google: "https://www.google.com/search?q=$",
  Amazon: "https://www.amazon.com/s?k=$",
  YouTube: "https://www.youtube.com/results?search_query=$",
  Maps: "https://www.google.com/maps/search/?api=1&query=$",
});

export function searchAddress(name, query) {
  const key = Object.keys(SEARCHES).find(k => k.toLowerCase() === name.toLowerCase());
  return key && query.trim() ? SEARCHES[key].replace("$", encodeURIComponent(query.trim())) : null;
}
