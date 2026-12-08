export const EXPLORER = 'https://explorer-test.qday.info';
export const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL || 'https://github.com/RaYYeR220/checkweigh';

export const txUrl = (hash: string, base = EXPLORER) => `${base}/tx/${hash}`;
export const addressUrl = (address: string, base = EXPLORER) => `${base}/address/${address}`;
export const contractUrl = (address: string, base = EXPLORER) => `${base}/address/${address}?tab=contract`;
export const repoPath = (p: string) => `${REPO_URL}/tree/main/${p}`;
