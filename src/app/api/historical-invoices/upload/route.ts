import { route, ok, fail } from '@/lib/api';
import { requirePermission } from '@/lib/permissions';
import { getMaxHistoricalPdfBytes } from '@/features/historical-invoice/pdf-validate';
import { uploadAndStageHistoricalPdf } from '@/features/historical-invoice/service';

export const dynamic = 'force-dynamic';

export const POST = route(async (request: Request) => {
  const user = await requirePermission('historical-invoice:upload');
  const maxBytes = getMaxHistoricalPdfBytes();

  const contentLengthRaw = request.headers.get('content-length');
  if (contentLengthRaw) {
    const contentLength = Number(contentLengthRaw);
    // Allow 64 KB multipart boundary overhead above max PDF byte limit.
    if (Number.isFinite(contentLength) && contentLength > maxBytes + 64 * 1024) {
      return fail(
        `Upload request exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB per-file limit.`,
        413,
      );
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail('The upload must be sent as multipart/form-data.', 400);
  }

  const allFiles = form.getAll('file').filter((entry): entry is File => entry instanceof File);
  if (allFiles.length === 0) {
    return fail('No PDF file was provided in the upload request.', 422);
  }
  if (allFiles.length > 1) {
    return fail('Upload one PDF file per request so batches stay within safe memory limits.', 400);
  }

  const file = allFiles[0]!;
  if (file.size === 0) {
    return fail('The uploaded PDF file is empty.', 422);
  }
  if (file.size > maxBytes) {
    return fail(
      `File "${file.name}" exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB maximum size limit.`,
      413,
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const record = await uploadAndStageHistoricalPdf({
    buffer,
    originalFilename: file.name || 'historical-invoice.pdf',
    mimeType: file.type || '',
    user,
  });

  return ok({ record }, 201);
});
