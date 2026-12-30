// #1208 stub: changes nothing.
export interface RetireOptions {
  siteDir: string;
  listPath: string;
  walkthroughSlugs: Set<string>;
  builtSlugs: Set<string>;
}
export interface RetireReport {
  retired: { slug: string; to: string; pageFound: boolean; imagesRemoved: { dir: string; files: number }[] }[];
  held: { slug: string; to: string }[];
}
export function retirePages(_options: RetireOptions): RetireReport {
  return { retired: [], held: [] };
}
export function formatReport(_report: RetireReport): string {
  return '';
}
