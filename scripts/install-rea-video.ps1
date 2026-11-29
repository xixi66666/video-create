$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$toolsRoot = Join-Path $projectRoot '.tools'
$source = Join-Path $toolsRoot 'rea-video-source'
$environment = Join-Path $toolsRoot 'rea-video'
$revision = '70a0d5ea314329a617d493ab5b4c9eddcdd1365c'

foreach ($command in @('git', 'uv', 'ffmpeg', 'ffprobe')) {
    if (!(Get-Command $command -ErrorAction SilentlyContinue)) { throw "Required command not found: $command" }
}
New-Item -ItemType Directory -Path $toolsRoot -Force | Out-Null
if (!(Test-Path -LiteralPath (Join-Path $source '.git'))) {
    git clone --quiet https://github.com/JuneYaooo/rea-video.git $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not clone rea-video.' }
}
git -C $source checkout --quiet --detach $revision
if ($LASTEXITCODE -ne 0) { throw 'Could not select the tested rea-video revision.' }

$python = Join-Path $environment 'Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    uv venv --python 3.12 $environment
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the Python 3.12 environment.' }
}
$packages = @(
    ($source + '[ocr]'), 'numpy==2.5.5', 'opencv-python-headless==4.14.0.94',
    'Pillow==13.0.0', 'PyYAML==6.0.4', 'videomd==1.2.0', 'onnxruntime==1.32.0',
    'rapidocr-onnxruntime==1.4.4', 'yt-dlp==2026.11.23'
)
uv pip install --python $python @packages
if ($LASTEXITCODE -ne 0) { throw 'Could not install rea-video and OCR.' }
# The upstream OCR extra also installs GUI OpenCV, which conflicts with headless OpenCV.
uv pip uninstall --python $python opencv-python
if ($LASTEXITCODE -ne 0) { throw 'Could not remove the conflicting OpenCV package.' }
uv pip install --python $python --reinstall-package opencv-python-headless 'opencv-python-headless==4.14.0.94'
if ($LASTEXITCODE -ne 0) { throw 'Could not restore headless OpenCV.' }
& $python -c 'import cv2, onnxruntime, rapidocr_onnxruntime, rea_video, videomd, yt_dlp'
if ($LASTEXITCODE -ne 0) { throw 'rea-video dependency check failed.' }
Write-Output 'rea-video is ready. Open N12 in the workbench.'
