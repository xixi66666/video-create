$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
if (-not $recognizer) { throw 'No local zh-CN recognizer' }
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizer)
try {
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $engine.SetInputToWaveFile($env:CREATOR_QA_TEMP_WAV)
    $phrases = @()
    while ($null -ne ($result = $engine.Recognize())) {
        $start = $result.Audio.AudioPosition.TotalSeconds
        $end = $start + $result.Audio.Duration.TotalSeconds
        if ($end -gt $start -and $result.Text.Trim()) {
            $phrases += @{startSeconds=$start; endSeconds=$end; text=$result.Text; confidence=$result.Confidence}
        }
    }
    ConvertTo-Json -InputObject @($phrases) -Compress
} finally {
    $engine.Dispose()
}
