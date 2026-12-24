/** apps/api/src/domain/forms/address.ts: the sign-up address by mail, which every form page shows beside the form. */
export const subscribeAddress = (slug: string, platformMailDomain: string): string => `cust-${slug}+subscribe@${platformMailDomain}`;
