/** What the editor shows about a file block. The server rewrites these from the file itself on every save. */
import { api, type FileDetail } from '../../lib/api.ts';
import type { FileFacts } from '../../lib/design.ts';
import { formatBytes } from '../../lib/format.ts';

export async function fileFacts(fileId: string): Promise<FileFacts | null> {
  const { file } = await api<{ file: FileDetail }>(`/api/files/${fileId}`);
  const address = file.paths.requestAddress?.address;
  return address ? { fileId, name: file.name, sizeText: formatBytes(file.sizeBytes), requestAddress: address } : null;
}
