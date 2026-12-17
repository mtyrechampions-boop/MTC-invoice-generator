import type {
  HistoricalExtractionStatus,
  HistoricalReviewStatus,
} from '@/models/HistoricalInvoice';

export interface DuplicateConflictDto {
  hasDuplicateInvoiceNumber: boolean;
  hasDuplicateFileHash: boolean;
  matchingHistoricalId: string | null;
  matchingGeneratedInvoiceId: string | null;
  reason: string | null;
}

export interface HistoricalInvoiceDto {
  id: string;
  invoiceNumber: string | null;
  invoiceNumberNumeric: number | null;
  invoiceDate: string | null;
  customerName: string;
  customerEmail: string;
  customerAddress: string;
  vehicleRegistration: string;
  vehicleModel: string;
  description: string;
  totalAmount: number | null;
  amountPaid: number | null;
  balanceDue: number | null;
  totalAmountPence: number | null;
  amountPaidPence: number | null;
  balanceDuePence: number | null;
  currency: string;
  originalFilename: string;
  fileHash: string;
  fileSize: number;
  uploadedBy: string;
  uploadedByName: string;
  uploadedAt: string;
  importedBy: string | null;
  importedAt: string | null;
  extractionStatus: HistoricalExtractionStatus;
  reviewStatus: HistoricalReviewStatus;
  missingFields: string[];
  suspiciousReasons: string[];
  duplicateConflict: DuplicateConflictDto;
  notes: string;
}

export interface HistoricalOverviewStats {
  totalImported: number;
  pendingReviewCount: number;
  duplicateFlaggedCount: number;
  manualReviewCount: number;
  totalInvoicedPence: number;
  totalPaidPence: number;
  totalOutstandingPence: number;
}

export interface HistoricalInvoiceListResult {
  rows: HistoricalInvoiceDto[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface BatchImportSummary {
  totalSelected: number;
  successfullyExtracted: number;
  successfullyImported: number;
  duplicatesDetected: number;
  failedUploads: number;
  awaitingManualReview: number;
  importedIds: string[];
  skipped: Array<{ id: string; filename: string; reason: string; status: HistoricalReviewStatus }>;
}
