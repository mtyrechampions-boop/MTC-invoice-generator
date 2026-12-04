<#
.SYNOPSIS
    Produces the ground-truth reference image of the original Word invoice.

.DESCRIPTION
    Drives the locally installed Microsoft Word to export the supplied template
    to PDF, then rasterises page 1 at 300 dpi using the Windows PDF renderer
    (Windows.Data.Pdf), and writes it to tests/fixtures/word-original-300dpi.png.

    This is how the template geometry in src/features/invoice/template-geometry.ts
    was measured, and how `npm run verify:template` knows what "correct" looks
    like. The rendered reference is committed, so the check itself runs on any
    machine; this script only needs running if the source document changes.

    REQUIREMENTS
      - Windows with Microsoft Word installed (uses Word COM automation).
      - The source .docx. By default it looks for "INVOICE MTC 1 (1) 5.docx" in
        docs/source/, then in the repository root, then in the user's Downloads.

.PARAMETER Source
    Path to the .docx to export. Overrides the search above.

.PARAMETER Out
    Output PNG path. Defaults to tests/fixtures/word-original-300dpi.png.

.PARAMETER Dpi
    Rasterisation density. Defaults to 300, which gives 2480 x 3508 px for A4 and
    matches REFERENCE_WIDTH in scripts/verify-template.ts. Changing it here means
    changing it there too.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/make-reference.ps1
#>
[CmdletBinding()]
param(
    [string] $Source,
    [string] $Out,
    [int]    $Dpi = 300
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot

# --------------------------------------------------------------- locate input
if (-not $Source) {
    $candidates = @(
        (Join-Path $repoRoot 'docs/source/INVOICE MTC 1 (1) 5.docx'),
        (Join-Path $repoRoot 'INVOICE MTC 1 (1) 5.docx'),
        (Join-Path $env:USERPROFILE 'Downloads/INVOICE MTC 1 (1) 5.docx'),
        (Join-Path $env:USERPROFILE 'Desktop/INVOICE MTC 1 (1) 5.docx')
    )
    $Source = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if (-not $Source -or -not (Test-Path $Source)) {
    Write-Error @"
Source document not found.

Put the supplied invoice template at:
  docs/source/INVOICE MTC 1 (1) 5.docx

or pass it explicitly:
  powershell -File scripts/make-reference.ps1 -Source "C:\path\to\invoice.docx"
"@
}

$Source = (Resolve-Path $Source).Path

if (-not $Out) { $Out = Join-Path $repoRoot 'tests/fixtures/word-original-300dpi.png' }
$outDir = Split-Path -Parent $Out
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

$pdfPath = Join-Path ([System.IO.Path]::GetTempPath()) ('mtc-reference-' + [guid]::NewGuid().ToString('N') + '.pdf')

Write-Host "Source : $Source"
Write-Host "PDF    : $pdfPath"
Write-Host "Output : $Out"
Write-Host ''

# ------------------------------------------------- export to PDF through Word
$word = $null
$doc = $null
try {
    Write-Host 'Starting Microsoft Word...'
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0

    $doc = $word.Documents.Open($Source, [ref]$false, [ref]$true)  # ConfirmConversions=false, ReadOnly=true

    # 17 = wdExportFormatPDF. Exporting through Word itself is the whole point:
    # it is the renderer the client sees, so it defines "correct".
    $doc.ExportAsFixedFormat($pdfPath, 17)

    Write-Host 'Exported to PDF.'
}
catch {
    Write-Error "Word export failed: $($_.Exception.Message)"
}
finally {
    if ($doc)  { try { $doc.Close([ref]$false) } catch {} }
    if ($word) { try { $word.Quit() } catch {} }
    if ($doc)  { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($doc) } catch {} }
    if ($word) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word) } catch {} }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}

if (-not (Test-Path $pdfPath)) { Write-Error "Word produced no PDF at $pdfPath" }

# --------------------------------------------- rasterise page 1 via WinRT PDF
Write-Host "Rasterising page 1 at $Dpi dpi..."

Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
[Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]   | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows, ContentType = WindowsRuntime] | Out-Null

# PowerShell 5.1 cannot pick the right AsTask overload for WinRT async
# operations, so each one is polled instead. Status 0 = Started.
function Wait-WinRtAsync {
    param($Operation)
    while ($Operation.Status -eq 0) { Start-Sleep -Milliseconds 25 }
    if ($Operation.Status -ne 1) { Write-Error "WinRT operation failed (status $($Operation.Status))." }
    if ($Operation.PSObject.Methods.Name -contains 'GetResults') { return $Operation.GetResults() }
    return $null
}

$file = Wait-WinRtAsync ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdfPath))
$pdf  = Wait-WinRtAsync ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file))

if ($pdf.PageCount -lt 1) { Write-Error 'The exported PDF has no pages.' }

$page = $pdf.GetPage(0)

# A4 is 595.3 x 841.9 pt; 1 pt = 1/72 in, so width in px = pt * dpi / 72.
$widthPx = [uint32][math]::Round($page.Size.Width * $Dpi / 72.0)

$options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
$options.DestinationWidth = $widthPx

$stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
Wait-WinRtAsync ($page.RenderToStreamAsync($stream, $options)) | Out-Null

$size = [int]$stream.Size
$reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
Wait-WinRtAsync ($reader.LoadAsync([uint32]$size)) | Out-Null

$bytes = New-Object byte[] $size
$reader.ReadBytes($bytes)
[System.IO.File]::WriteAllBytes($Out, $bytes)

$reader.Dispose()
$stream.Dispose()
$page.Close()
Remove-Item $pdfPath -Force -ErrorAction SilentlyContinue

# PNG files end with the IEND chunk; checking for it catches a truncated write.
$tail = [System.IO.File]::ReadAllBytes($Out)[-8..-1]
$iend = ($tail[4..7] | ForEach-Object { [char]$_ }) -join ''
if ($iend -ne 'IEND') { Write-Error "Output does not end with a PNG IEND chunk; it may be truncated." }

$info = Get-Item $Out
Write-Host ''
Write-Host "Wrote $($info.FullName) ($([math]::Round($info.Length / 1KB)) KB, ${widthPx}px wide)" -ForegroundColor Green
Write-Host 'Now run:  npm run verify:template'
