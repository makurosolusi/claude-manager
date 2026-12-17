// test-only: fake tool output in the shapes macOS prints (scrubbed); nothing here runs a real tool.
export const LSAPPINFO = `
 1) "loginwindow" ASN:0x0-0x2002: (in front)
    bundleID="com.apple.loginwindow"
    bundle path="/System/Library/CoreServices/loginwindow.app"
    executable path="/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"
    pid = 169 type="UIElement" flavor=3 Version="3037.6.3" fileType="APPL" creator="lgnw" Arch=ARM64

 2) "universalaccessd" ASN:0x0-0x8008:
    bundleID=[ NULL ]
    bundle path="/usr/sbin/universalaccessd"
    executable path="/usr/sbin/universalaccessd"
    pid = 394 !signalled type="BackgroundOnly" flavor=3 Version=[ NULL ]  fileType="????" creator="????" Arch=ARM64

 3) "Google Chrome" ASN:0x0-0x1b01b:
    bundleID="com.google.Chrome"
    bundle path="/Applications/Google Chrome.app"
    executable path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    pid = 500 type="Foreground" flavor=3 Version="130.0" fileType="APPL" creator="rimZ" Arch=ARM64

 4) "broken" ASN:0x0-0x9009:
    bundleID="com.example.broken"
`;
export const TOP = `Processes: 549 total, 3 running
Load Avg: 2.11, 2.49, 2.58

PID    MEM   CMPRS
500    1536M 512M
501    512M+ 0B
502    4113K 2160K-
bad    1M    1M
`;
export const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages stored in compressor:              300000.
Pages occupied by compressor:            100000.
`;
