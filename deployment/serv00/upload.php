<?php
declare(strict_types=1);

/**
 * Optional standalone Serv00-compatible receiver for OmniGet GitHub Actions.
 * Deploy as public_html/omniget/upload.php (NOT the token file).
 * Secret: use OMNIGET_UPLOAD_TOKEN environment variable, or create the file
 * dirname(__DIR__, 2) . '/.omniget-upload-token' OUTSIDE public_html.
 * Requires a PHP upload_max_filesize/post_max_size larger than the package.
 */

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'");
header('Cache-Control: no-store');

function finish(int $status, array $payload): never {
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || ($_GET['api'] ?? '') !== 'upload') {
    header('Allow: POST');
    finish(405, ['ok' => false, 'error' => 'POST ?api=upload required']);
}

$secretFile = dirname(__DIR__, 2) . '/.omniget-upload-token';
$expected = getenv('OMNIGET_UPLOAD_TOKEN');
if (!is_string($expected) || $expected === '') {
    $expected = is_file($secretFile) ? trim((string)file_get_contents($secretFile)) : '';
}
if (strlen($expected) < 32) {
    finish(503, ['ok' => false, 'error' => 'Upload token not configured securely']);
}
$header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
if ($header === '' && function_exists('getallheaders')) {
    foreach (getallheaders() as $key => $value) {
        if (strcasecmp($key, 'authorization') === 0) { $header = (string)$value; break; }
    }
}
if (!preg_match('/\ABearer ([!-~]+)\z/D', (string)$header, $match) || !hash_equals($expected, $match[1])) {
    finish(401, ['ok' => false, 'error' => 'Unauthorized']);
}

if (!isset($_FILES['file']) || !is_array($_FILES['file'])) {
    finish(413, ['ok' => false, 'error' => 'No multipart file; check post_max_size on Serv00']);
}
$upload = $_FILES['file'];
if ((int)($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
    finish(413, ['ok' => false, 'error' => 'PHP file upload failed; check upload_max_filesize']);
}
$filename = basename(str_replace('\\', '/', (string)($upload['name'] ?? '')));
if (!preg_match('/\A[A-Za-z0-9][A-Za-z0-9_.+\-]{0,180}\z/D', $filename)
    || !preg_match('/\.(?:pkg\.tar\.zst|tar\.gz|zip|xpi|txt|md|apk|aab|appimage|deb|rpm|exe|msi|dmg|ipa|7z)\z/iD', $filename)) {
    finish(400, ['ok' => false, 'error' => 'Invalid release filename or extension']);
}

$sizeField = (string)($_POST['size'] ?? '');
$hashField = strtolower((string)($_POST['sha256'] ?? ''));
if (!ctype_digit($sizeField) || strlen($sizeField) > 12 || !preg_match('/\A[a-f0-9]{64}\z/D', $hashField)) {
    finish(400, ['ok' => false, 'error' => 'Valid size and SHA-256 metadata required']);
}
$size = (int)$sizeField;
$tmp = (string)($upload['tmp_name'] ?? '');
if ($size < 1 || $size > 2_000_000_000 || !is_uploaded_file($tmp) || filesize($tmp) !== $size) {
    finish(400, ['ok' => false, 'error' => 'Invalid file size or upload source']);
}
$computedHash = hash_file('sha256', $tmp);
if (!is_string($computedHash) || !hash_equals($hashField, $computedHash)) {
    finish(422, ['ok' => false, 'error' => 'SHA-256 mismatch']);
}

$runId = (string)($_POST['run_id'] ?? '');
$attempt = (string)($_POST['run_attempt'] ?? '1');
if (!preg_match('/\A[0-9]{1,16}\z/D', $runId) || !preg_match('/\A[0-9]{1,4}\z/D', $attempt)) {
    finish(400, ['ok' => false, 'error' => 'Invalid GitHub run ID']);
}
$releaseRoot = __DIR__ . '/releases';
$releaseDir = $releaseRoot . '/' . $runId . '-' . $attempt;
foreach ([$releaseRoot, $releaseDir] as $folder) {
    if (is_link($folder)) finish(403, ['ok' => false, 'error' => 'Symlink destination forbidden']);
    if (!is_dir($folder) && !mkdir($folder, 0755) && !is_dir($folder)) {
        finish(500, ['ok' => false, 'error' => 'Release directory not writable']);
    }
}
$destination = $releaseDir . '/' . $filename;
$lock = fopen($releaseDir . '/.publish.lock', 'c');
if ($lock === false || !flock($lock, LOCK_EX)) finish(500, ['ok' => false, 'error' => 'Cannot lock release directory']);
if (is_link($destination)) finish(403, ['ok' => false, 'error' => 'Symlink destination forbidden']);
if (is_file($destination)) {
    if (hash_equals($hashField, (string)hash_file('sha256', $destination))) {
        finish(200, ['ok' => true, 'status' => 'already_present', 'file' => $filename, 'sha256' => $hashField]);
    }
    finish(409, ['ok' => false, 'error' => 'Release filename already exists with different content']);
}

$stage = $releaseDir . '/.' . bin2hex(random_bytes(12)) . '.part';
if (!move_uploaded_file($tmp, $stage)) finish(500, ['ok' => false, 'error' => 'Cannot stage upload']);
chmod($stage, 0644);
if (!rename($stage, $destination)) {
    unlink($stage);
    finish(500, ['ok' => false, 'error' => 'Cannot publish upload']);
}
finish(201, ['ok' => true, 'status' => 'published', 'file' => $filename, 'size' => $size,
             'sha256' => $hashField, 'path' => 'releases/' . $runId . '-' . $attempt . '/' . $filename]);
