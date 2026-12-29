# Blockbench MCP for Windows. Fetches the installer of the newest release and starts it.
# https://github.com/Efkrdnz/Blockbench-MCP
& {
  $ErrorActionPreference = 'Stop'
  $from = if ($env:BBMCP_FROM) { $env:BBMCP_FROM } else { 'https://github.com/Efkrdnz/Blockbench-MCP/releases/latest/download' }
  $folder = [IO.Path]::Combine([IO.Path]::GetTempPath(), 'blockbench-mcp-' + [Guid]::NewGuid().ToString('N'))
  $file = [IO.Path]::Combine($folder, 'Install-Blockbench-MCP.cmd')
  $pause = $env:BBMCP_NO_PAUSE
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    [void][IO.Directory]::CreateDirectory($folder)
    [Net.WebClient]::new().DownloadFile("$from/Install-Blockbench-MCP.cmd", $file)
    $env:BBMCP_NO_PAUSE = '1'
    & $file --go
  } finally {
    $env:BBMCP_NO_PAUSE = $pause
    if ([IO.Directory]::Exists($folder)) { [IO.Directory]::Delete($folder, $true) }
  }
}
