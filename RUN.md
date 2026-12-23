# Cài và chạy Studio Màu trên macOS và Windows

**Yêu cầu dành cho Agent:** Tìm thư mục chứa file này và `package-lock.json`, rồi thực hiện các bước bên dưới trên máy hiện tại. Khi xong, giữ Vite chạy và báo URL đã kiểm tra. Nếu có lỗi, báo lệnh lỗi và nguyên nhân cụ thể.

## 1. Chuẩn bị thư mục project

- Mở Terminal hoặc PowerShell tại thư mục gốc của project. Đường dẫn có thể nằm trên SSD hoặc ổ trong và có thể chứa dấu cách.
- Bản sao nên có `.git`, `src/`, `public/`, `package.json`, `package-lock.json` và `.env.local` nếu bản gốc có tệp này. Giữ cả các tệp chưa commit khi chép. npm sẽ cài lại `node_modules` theo máy hiện tại.
- Cần mạng để tải Node.js và thư viện trong lần cài đầu. Trên Mac đã thử được cách chạy trực tiếp từ SSD TylerSSD. Nếu ổ exFAT cài chậm hoặc gây lỗi quyền tệp trên máy mới, chép project vào ổ trong rồi tiếp tục từ bản đó.

## 2. Chọn Node.js

Bản đã kiểm thử dùng **Node.js 24.12.0**. Ưu tiên Node 24 LTS từ **24.12.0** trở lên vì các gói Firebase trong lockfile yêu cầu mức này.

**macOS**

```bash
node --version
npm --version
```

**Windows PowerShell**

```powershell
node --version
npm.cmd --version
```

Nếu Node và npm đã phù hợp, đi thẳng đến bước 3. Nếu thiếu hoặc quá cũ, chạy khối tương ứng bên dưới. Các khối tải Node 24 LTS từ [kho phát hành chính thức](https://nodejs.org/download/release/latest-v24.x/), kiểm tra SHA-256 và thêm Node vào PATH của phiên terminal hiện tại. Tiếp tục chạy bước 3 trong cùng phiên đó.

### macOS — Node cục bộ, không cần sudo

Chạy cả khối trong Terminal macOS.

```bash
setup_studio_mau_node() {
  case "$(uname -m)" in
    arm64) studio_arch=arm64 ;;
    x86_64)
      studio_arch=x64
      if [ "$(sysctl -in hw.optional.arm64 2>/dev/null)" = "1" ]; then
        studio_arch=arm64
      fi ;;
    *) printf '%s\n' 'Kiến trúc macOS chưa được hỗ trợ.' >&2; return 1 ;;
  esac

  studio_base=https://nodejs.org/download/release/latest-v24.x
  studio_runtime=$(mktemp -d "${TMPDIR:-/tmp}/studio-mau-node.XXXXXX") || return 1
  curl -fsSL "$studio_base/SHASUMS256.txt" -o "$studio_runtime/checksums" || return 1
  studio_archive=$(awk -v suffix="-darwin-$studio_arch.tar.gz" '$2 ~ (suffix "$") {print $2; exit}' "$studio_runtime/checksums")
  test -n "$studio_archive" || return 1
  curl -fsSL "$studio_base/$studio_archive" -o "$studio_runtime/$studio_archive" || return 1
  (
    cd "$studio_runtime" &&
    awk -v name="$studio_archive" '$2 == name {print}' checksums | shasum -a 256 -c - &&
    tar -xzf "$studio_archive"
  ) || return 1
  export PATH="$studio_runtime/${studio_archive%.tar.gz}/bin:$PATH"
  node --version && npm --version
}
setup_studio_mau_node
```

### Windows — Node cục bộ, không cần quyền quản trị

Chạy cả khối trong PowerShell. Dùng `npm.cmd` để PowerShell gọi đúng npm đi kèm Node.

```powershell
$studioArch = switch ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()) {
    'Arm64' { 'arm64' }
    'X64'   { 'x64' }
    default { throw 'Kien truc Windows chua duoc ho tro.' }
}
$studioBase = 'https://nodejs.org/download/release/latest-v24.x'
$studioRuntime = Join-Path ([System.IO.Path]::GetTempPath()) ("studio-mau-node-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $studioRuntime -ErrorAction Stop | Out-Null
$studioChecksums = Invoke-WebRequest -UseBasicParsing -Uri "$studioBase/SHASUMS256.txt" -ErrorAction Stop
$studioPattern = '^([0-9a-f]{64})\s+(node-v24\.[0-9.]+-win-' + $studioArch + '\.zip)\s*$'
$studioEntry = $studioChecksums.Content -split '\r?\n' | Where-Object { $_ -match $studioPattern } | Select-Object -First 1
$studioMatch = [regex]::Match([string]$studioEntry, $studioPattern)
if (-not $studioMatch.Success) { throw 'Khong tim thay goi Node phu hop.' }
$studioHash = $studioMatch.Groups[1].Value
$studioArchive = $studioMatch.Groups[2].Value
$studioZip = Join-Path $studioRuntime $studioArchive
Invoke-WebRequest -UseBasicParsing -Uri "$studioBase/$studioArchive" -OutFile $studioZip -ErrorAction Stop
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $studioZip).Hash -ne $studioHash) {
    throw 'SHA-256 cua goi Node khong khop.'
}
Expand-Archive -LiteralPath $studioZip -DestinationPath $studioRuntime -ErrorAction Stop
$studioBin = Join-Path $studioRuntime ([System.IO.Path]::GetFileNameWithoutExtension($studioArchive))
$env:Path = "$studioBin;$env:Path"
node --version
npm.cmd --version
```

## 3. Cài, build và khởi động

Giữ `.env.local` đã chép sang. Nếu tệp thiếu hoặc thiếu `VITE_DEMO_PROXY_URL`, Agent có thể bổ sung dòng sau để dùng Worker hiện có của project. Bảo toàn các cấu hình khác và khởi động lại Vite nếu sửa file sau khi Vite đã chạy.

```dotenv
VITE_DEMO_PROXY_URL=https://studio-mau-gemini-proxy.studio-color-tyler.workers.dev
```

### macOS — từ thư mục gốc của project

```bash
npm ci && npm run typecheck && npm run build &&
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

### Windows — từ thư mục gốc của project trong PowerShell

```powershell
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci that bai.' }
npm.cmd run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Kiem tra TypeScript that bai.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build that bai.' }
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Chạy các lệnh cài và build trong terminal hiện tại. Để Vite chạy trong một terminal hoặc phiên tiến trình riêng mà Agent có thể giữ mở. Nếu dùng Node cục bộ ở bước 2, phiên mới cần cùng PATH hoặc phải gọi Node/npm qua đường dẫn đã giải nén.

## 4. Kiểm tra trước khi báo xong

1. Mở **<http://localhost:5173>**. Kiểm tra trang **Studio Màu** tải được và đưa một ảnh mẫu trong `prompts/demo/` vào để kiểm tra khung ảnh nếu có trình duyệt. Nếu Agent chỉ có terminal, dùng `curl -fsS http://localhost:5173/` trên macOS hoặc `Invoke-WebRequest -UseBasicParsing http://localhost:5173/` trên Windows và kiểm tra HTTP 200 cùng tiêu đề Studio Màu.
2. Nếu cổng 5173 đang được dùng, xác minh có đúng một phiên Studio Màu của thư mục này đang chạy để dùng lại. Nếu là tiến trình khác, báo tên tiến trình hoặc PID trước khi yêu cầu người dùng giải phóng cổng. Worker hiện hỗ trợ localhost cổng 5173.
3. Phần giao diện chạy với các lệnh ở trên. Các thao tác AI có thể cần đăng nhập Google lại trên trình duyệt mới. Preset và key Gemini cá nhân lưu trong trình duyệt cũ cần được chuyển hoặc nhập lại riêng.
4. Báo phiên bản Node, URL localhost, kết quả build và trạng thái đã mở được ảnh mẫu hay mới kiểm tra qua HTTP. Việc khởi động localhost dùng Worker đã triển khai. Chỉ cài thêm thư viện trong `cloudflare-worker/` nếu người dùng yêu cầu làm việc với mã Worker.
