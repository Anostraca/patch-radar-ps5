#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Prepare or repair the ps5-react framework checkout used to build Patch Radar.
# Idempotent: safe to run again at any time.
set -euo pipefail

T=${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}
# Absolute, since the library builds below change directory; no whitespace, which curl's configure
# cannot take in a path.
case $T in /*) ;; *) T=$PWD/$T ;; esac
case $T in *[[:space:]]*)
  echo "setup-toolchain: the toolchain folder must not contain whitespace: '$T' (set PATCH_RADAR_TOOLCHAIN)" >&2
  exit 1 ;;
esac
R=$T/ps5-react
D=$R/.deps

FRAMEWORK_URL=https://github.com/half144/ps5-react.git
FRAMEWORK_REV=7ebb91f44707f7d5e5728bdc7e5bb0f177021e3b
PLATFORM_URL=https://github.com/MyLuxy/overdrive-deps.git
PLATFORM_BRANCH=ps5-homebrew-ui
PLATFORM_REV=4bd942579dd981b3df9c740438489ca6a614ddc0
OPENGL_NAME=ps5-opengl-sdk-1.0.0.tar.gz
OPENGL_URL=https://github.com/MyLuxy/overdrive-deps/releases/download/ps5-opengl-v1.0.0/$OPENGL_NAME
COMPILER_RT_BASE=https://apt.llvm.org/jammy/pool/main/l/llvm-toolchain-18
BUILTINS_NAME=libclang_rt.builtins-x86_64.a
PATCHED_FILES=(native/ps5/filesystem_access.cpp tools/test_filesystem_roots.cpp)

die() { echo "setup-toolchain: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "missing host tool: $1"; }

# Value of a dotted key in the framework's dependencies.lock.json.
lock_value() {
  node -e 'const [file, key] = process.argv.slice(1);
    let v = JSON.parse(require("fs").readFileSync(file, "utf8"));
    for (const k of key.split(".")) v = v[k];
    process.stdout.write(String(v));' "$R/dependencies.lock.json" "$1"
}

sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }

# download <url> <target> <sha256>: fetch to a temporary name, check, then move in place.
download() {
  local url=$1 target=$2 expected=$3 tmp=$2.download
  echo "downloading $(basename "$target")"
  curl -fL --retry 2 -o "$tmp" "$url" || { rm -f "$tmp"; die "cannot fetch $target (from $url)"; }
  local actual
  actual=$(sha256_of "$tmp")
  [ "$actual" = "$expected" ] || { rm -f "$tmp"; die "sha256 mismatch for $target: got $actual, expected $expected"; }
  mv "$tmp" "$target"
}

need git
need node
need npm
need curl

mkdir -p "$T"

# --- framework checkout ---------------------------------------------------------------
# A fresh checkout is cloned and set to the pinned commit; an existing one is left as it is.
if [ ! -d "$R" ]; then
  git clone "$FRAMEWORK_URL" "$R" || die "cannot clone $FRAMEWORK_URL"
  git -C "$R" checkout "$FRAMEWORK_REV" || die "cannot check out $FRAMEWORK_REV in $R"
fi

# --- seed .deps (build workarounds) ---------------------------------------------------
# Each item is skipped when present, so this repairs an interrupted setup and is a no-op on a
# complete checkout. The framework's build verifies the hashes again on every run.
mkdir -p "$D"

# The framework's pinned platform URL is not reachable; a mirror carries the same commit. The clone
# is checked out at that commit, and the setup stops when the mirror does not have it.
if [ ! -d "$D/platform" ]; then
  rm -rf "$D/platform.tmp"
  git clone --branch "$PLATFORM_BRANCH" "$PLATFORM_URL" "$D/platform.tmp" \
    || die "cannot fetch $D/platform (from $PLATFORM_URL)"
  git -C "$D/platform.tmp" checkout --detach "$PLATFORM_REV" \
    || die "cannot fetch $D/platform (commit $PLATFORM_REV missing in $PLATFORM_URL)"
  mv "$D/platform.tmp" "$D/platform"
fi

# The framework's own URL for this archive answers 404; a mirror release serves it. The download is
# checked against the sha256 pinned in dependencies.lock.json, so other bytes stop the setup.
if [ ! -f "$D/$OPENGL_NAME" ]; then
  download "$OPENGL_URL" "$D/$OPENGL_NAME" "$(lock_value ps5OpenGL.sha256)"
fi

# Python 3.12 cannot open the .deb's data.tar.zst, so the library is extracted here. The .deb is
# checked against the sha256 pinned in dependencies.lock.json before anything is extracted.
if [ ! -f "$D/$BUILTINS_NAME" ]; then
  need ar
  need zstd
  if [ ! -f "$D/compiler-rt-18.deb" ]; then
    download "$COMPILER_RT_BASE/$(lock_value compilerRt.package)" "$D/compiler-rt-18.deb" \
      "$(lock_value compilerRt.sha256)"
  fi
  ar p "$D/compiler-rt-18.deb" data.tar.zst | zstd -dc \
    | tar -xOf - "*/$BUILTINS_NAME" > "$D/$BUILTINS_NAME.tmp" \
    || { rm -f "$D/$BUILTINS_NAME.tmp"; die "cannot extract $D/$BUILTINS_NAME from compiler-rt-18.deb"; }
  [ -s "$D/$BUILTINS_NAME.tmp" ] || { rm -f "$D/$BUILTINS_NAME.tmp"; die "empty $D/$BUILTINS_NAME"; }
  mv "$D/$BUILTINS_NAME.tmp" "$D/$BUILTINS_NAME"
fi

# --- HTTP/2 libraries: libnghttp2.a and a libcurl.a built with it, under $T/http2 --------------
# The framework links the pinned pacbrew libcurl.a, which has no HTTP/2, and one source site answers
# every HTTP/1.1 request with 403. This builds libnghttp2 (library only) and the SAME curl version with
# the options of the pacbrew recipe (ps5-payload-dev/pacbrew-repo v0.40.2, curl/PKGBUILD) plus nghttp2,
# cross-compiled with the framework's payload SDK. OpenSSL, zlib, zstd and libpsl come from the pinned
# pacbrew archive the framework itself links (its sha256 in dependencies.lock.json), so curl is built
# against the very libraries it is linked with. The results go to $H2/out, and the http2 patch below
# points the PS5 link at them. Under $D this step only adds the framework's own pinned downloads when
# they are missing (sdk.zip and its sdk/ folder, network-ports.tar.gz), as the framework's build would.
# Skipped when $H2/out/.complete names the same inputs (recipe revision, both tarballs, the pacbrew
# archive, the SDK, the LLVM major version) and both libraries still hash to the values it recorded;
# anything else rebuilds in a fresh directory. scripts/build.sh reads H2_RECIPE, NGHTTP2_SHA256 and
# CURL_SHA256 from this file. Bump H2_RECIPE whenever the configure or CMake options below change.
H2=$T/http2
H2_RECIPE=2
NGHTTP2_VERSION=1.71.0
NGHTTP2_URL=https://github.com/nghttp2/nghttp2/releases/download/v$NGHTTP2_VERSION/nghttp2-$NGHTTP2_VERSION.tar.xz
NGHTTP2_SHA256=c0f55121d88650e4b9227aec28cebaf664d2417ca60fe70be0f8d38829f52116
CURL_VERSION=8.18.0
CURL_URL=https://github.com/curl/curl/releases/download/curl-${CURL_VERSION//./_}/curl-$CURL_VERSION.tar.xz
CURL_SHA256=40df79166e74aa20149365e11ee4c798a46ad57c34e4f68fd13100e2c9a91946
PS5_SDK=$D/sdk/ps5-payload-sdk
PORTS_ARCHIVE=$D/network-ports.tar.gz
LLVM_BIN=${PS5_LLVM:-/opt/homebrew/opt/llvm@18/bin}
[ -x "$LLVM_BIN/llvm-config" ] || die "http2 libraries: LLVM 18 not found at $LLVM_BIN (set PS5_LLVM, as for the framework's build)"
LLVM_MAJOR=$("$LLVM_BIN/llvm-config" --version | cut -d. -f1)
[ -n "$LLVM_MAJOR" ] || die "http2 libraries: cannot read the version of $LLVM_BIN/llvm-config"
H2_INPUTS=$(printf '%s\n' "recipe $H2_RECIPE" "nghttp2 $NGHTTP2_VERSION $NGHTTP2_SHA256" \
  "curl $CURL_VERSION $CURL_SHA256" "ports $(lock_value networkPorts.sha256)" "sdk $(lock_value sdk.sha256)" \
  "llvm $LLVM_MAJOR")
h2_built() {
  local stamp=$H2/out/.complete lib
  [ -f "$stamp" ] && [ "$(head -n 6 "$stamp")" = "$H2_INPUTS" ] || return 1
  for lib in libcurl.a libnghttp2.a; do
    [ -f "$H2/out/lib/$lib" ] && grep -qxF "$lib $(sha256_of "$H2/out/lib/$lib")" "$stamp" || return 1
  done
}
# Unpack the framework's pinned payload SDK when it is missing.
ensure_sdk() {
  [ ! -x "$PS5_SDK/bin/prospero-lld" ] || return 0
  need unzip
  [ -f "$D/sdk.zip" ] || download "$(lock_value sdk.url)" "$D/sdk.zip" "$(lock_value sdk.sha256)"
  [ "$(sha256_of "$D/sdk.zip")" = "$(lock_value sdk.sha256)" ] \
    || die "$D/sdk.zip does not match the sha256 in dependencies.lock.json"
  unzip -q -o "$D/sdk.zip" -d "$D/sdk" || die "cannot unpack $D/sdk.zip"
  chmod +x "$PS5_SDK"/bin/*
  [ -x "$PS5_SDK/bin/prospero-lld" ] || die "$D/sdk.zip has an unexpected layout"
}
if ! h2_built; then
  need make
  need cmake
  # The SDK and the pacbrew archive are the framework's own pinned downloads; a fresh checkout gets
  # them here, exactly as its build would (same URL, same sha256, same place). Both are checked
  # against dependencies.lock.json before anything in them is used.
  ensure_sdk
  [ -f "$PORTS_ARCHIVE" ] || download "$(lock_value networkPorts.url)" "$PORTS_ARCHIVE" "$(lock_value networkPorts.sha256)"
  [ "$(sha256_of "$PORTS_ARCHIVE")" = "$(lock_value networkPorts.sha256)" ] \
    || die "http2 libraries: $PORTS_ARCHIVE does not match the sha256 in dependencies.lock.json"

  # Each tarball is checked before anything in it is read, on every build (not only when fetched).
  mkdir -p "$H2/downloads"
  for item in "nghttp2-$NGHTTP2_VERSION.tar.xz $NGHTTP2_URL $NGHTTP2_SHA256" "curl-$CURL_VERSION.tar.xz $CURL_URL $CURL_SHA256"; do
    read -r name url sum <<<"$item"
    [ -f "$H2/downloads/$name" ] || download "$url" "$H2/downloads/$name" "$sum"
    [ "$(sha256_of "$H2/downloads/$name")" = "$sum" ] || die "http2 libraries: sha256 mismatch for $H2/downloads/$name"
  done

  echo "building libnghttp2 $NGHTTP2_VERSION and libcurl $CURL_VERSION with HTTP/2 (log: $H2/build/*.log)"
  rm -rf "$H2/build" "$H2/out.tmp"
  mkdir -p "$H2/build/deps" "$H2/out.tmp/lib"
  B=$H2/build
  tar -xJf "$H2/downloads/nghttp2-$NGHTTP2_VERSION.tar.xz" -C "$B" || die "cannot unpack nghttp2-$NGHTTP2_VERSION.tar.xz"
  tar -xJf "$H2/downloads/curl-$CURL_VERSION.tar.xz" -C "$B" || die "cannot unpack curl-$CURL_VERSION.tar.xz"
  HB=opt/ps5-payload-sdk/target/user/homebrew
  tar -xzf "$PORTS_ARCHIVE" -C "$B/deps" --strip-components 5 \
    "$HB/include/openssl" "$HB/include/zlib.h" "$HB/include/zconf.h" "$HB/include/zstd.h" "$HB/include/zstd_errors.h" \
    "$HB/include/zdict.h" "$HB/include/libpsl.h" \
    "$HB/lib/libssl.a" "$HB/lib/libcrypto.a" "$HB/lib/libz.a" "$HB/lib/libzstd.a" "$HB/lib/libpsl.a" \
    || die "http2 libraries: cannot extract OpenSSL, zlib, zstd and libpsl from $PORTS_ARCHIVE"
  # The SDK's wrappers find LLVM through LLVM_CONFIG. Its prospero.sh is not sourced: it exports
  # DESTDIR=<SDK>/target, and nothing may be installed into the SDK. Compiler and linker settings of
  # the caller's environment are dropped, so only the paths given here reach the builds.
  (
    unset DESTDIR CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBS CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH \
      OBJC_INCLUDE_PATH LIBRARY_PATH
    export LLVM_CONFIG=$LLVM_BIN/llvm-config
    # nghttp2's assert() texts name its source files: without this they carry this Mac's home folder.
    export CCC_OVERRIDE_OPTIONS="# +-ffile-prefix-map=$(cd "$B" && pwd -P)=http2 +-ffile-prefix-map=$B=http2"
    # libnghttp2 only: no applications, examples, tests, documentation or optional libraries.
    "$PS5_SDK/bin/prospero-cmake" -S "$B/nghttp2-$NGHTTP2_VERSION" -B "$B/nghttp2-build" \
      -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$B/nghttp2" -DCMAKE_INSTALL_LIBDIR=lib \
      -DCMAKE_VERBOSE_MAKEFILE=OFF -DENABLE_LIB_ONLY=ON -DBUILD_SHARED_LIBS=OFF -DBUILD_STATIC_LIBS=ON \
      -DENABLE_DOC=OFF -DBUILD_TESTING=OFF -DENABLE_FAILMALLOC=OFF -DENABLE_HTTP3=OFF \
      -DWITH_LIBXML2=OFF -DWITH_JEMALLOC=OFF >"$B/nghttp2-configure.log" 2>&1 || exit 11
    cmake --build "$B/nghttp2-build" -j 6 >"$B/nghttp2-build.log" 2>&1 || exit 12
    cmake --install "$B/nghttp2-build" >"$B/nghttp2-install.log" 2>&1 || exit 13
    # The pacbrew recipe's configure line (curl-config --configure of the pinned libcurl.a) plus
    # nghttp2. Its other steps are left out: autoreconf (the release tarball ships its configure),
    # the curl tool's xattr edit and the CA bundle fetch (only the library is built here; the title
    # passes its own CA file). Paths are given explicitly and pkg-config is turned off, so nothing of
    # the host can be picked up; the features match the pinned build (alt-svc AsynchDNS HSTS
    # HTTPS-proxy IPv6 Largefile libz NTLM PSL SSL threadsafe TLS-SRP UnixSockets zstd) plus HTTP2.
    cd "$B/curl-$CURL_VERSION" || exit 14
    ./configure --prefix=/user/homebrew --host=x86_64-pc-freebsd \
      --enable-static --disable-shared --with-openssl="$B/deps" \
      --with-ca-bundle=/user/homebrew/etc/ca-bundle.crt --disable-docs \
      --with-zlib="$B/deps" --with-zstd="$B/deps" --with-libpsl="$B/deps" --with-nghttp2="$B/nghttp2" \
      CC="$PS5_SDK/bin/prospero-clang" AR="$PS5_SDK/bin/prospero-ar" RANLIB="$PS5_SDK/bin/prospero-ranlib" \
      NM="$PS5_SDK/bin/prospero-nm" STRIP="$PS5_SDK/bin/prospero-strip" PKG_CONFIG=false \
      >"$B/curl-configure.log" 2>&1 || exit 15
    make -C lib -j 6 libcurl.la >"$B/curl-build.log" 2>&1 || exit 16
  ) || die "http2 libraries: the build failed (exit $?, 11-13 nghttp2, 15-16 curl); see the logs in $B"
  # curl's configure drops a library it cannot use with only a warning: each one must be in.
  for feature in USE_NGHTTP2 USE_OPENSSL HAVE_LIBZ HAVE_ZSTD USE_LIBPSL USE_THREADS_POSIX; do
    grep -qx "#define $feature 1" "$B/curl-$CURL_VERSION/lib/curl_config.h" \
      || die "http2 libraries: curl was configured without $feature; see $B/curl-configure.log"
  done
  cp "$B/nghttp2/lib/libnghttp2.a" "$B/curl-$CURL_VERSION/lib/.libs/libcurl.a" "$H2/out.tmp/lib/" \
    || die "http2 libraries: the built libraries are missing in $B"
  # nghttp2's MIT license asks that its notice travel with the binary; the http2 patch copies it into
  # the title's notices (curl's is there already, from the framework's pacbrew notices).
  cp "$B/nghttp2-$NGHTTP2_VERSION/COPYING" "$H2/out.tmp/nghttp2-COPYING" \
    || die "http2 libraries: $B/nghttp2-$NGHTTP2_VERSION/COPYING is missing"
  { printf '%s\n' "$H2_INPUTS"
    for lib in libcurl.a libnghttp2.a; do printf '%s %s\n' "$lib" "$(sha256_of "$H2/out.tmp/lib/$lib")"; done
  } > "$H2/out.tmp/.complete"
  rm -rf "$H2/out" && mv "$H2/out.tmp" "$H2/out"
  rm -rf "$B"
  h2_built || die "http2 libraries: $H2/out does not match its stamp after the build"
fi

# --- payload SDK start-up code: firmware 14.x ------------------------------------------------
# lapy.elf, the helper that gets the title its file-system access, starts with the SDK's crt1.o,
# whose table of kernel addresses per firmware ends at 13.60 in the pinned SDK (0.42). On a firmware
# that is not in the table the helper ends before its main() and the title reads nothing (issue #2).
# This builds crt1.o again from the SDK's own source at the same release, with the 14.x entry of the
# SDK's later source (commit dfcd88c, 14.00 to 14.42; no release has all of it yet), and puts it in
# place of the unpacked SDK's crt1.o. Without the entry the same build gives the released crt1.o's
# code, instruction for instruction (checked with LLVM 18.1.8). Skipped when $CRT/.complete names the
# same inputs and the SDK's crt1.o still hashes to the value it recorded. scripts/build.sh reads
# CRT_RECIPE and SDK_SRC_REV from this file. Bump CRT_RECIPE whenever the entry below changes; drop
# this step once the framework pins an SDK that knows these firmwares.
CRT=$T/sdk-crt
CRT_RECIPE=1
SDK_SRC_URL=https://github.com/ps5-payload-dev/sdk.git
SDK_SRC_VERSION=0.42
SDK_SRC_REV=4eb701204fc3f8d31e84cf8ca272974e2be9c867
CRT1=$PS5_SDK/target/lib/crt1.o
CRT_INPUTS=$(printf '%s\n' "recipe $CRT_RECIPE" "source $SDK_SRC_REV" "llvm $LLVM_MAJOR")
crt_built() {
  [ -f "$CRT/.complete" ] && [ -f "$CRT1" ] && [ "$(head -n 3 "$CRT/.complete")" = "$CRT_INPUTS" ] \
    && grep -qxF "crt1.o $(sha256_of "$CRT1")" "$CRT/.complete"
}
if ! crt_built; then
  need make
  [ "$(lock_value sdk.version)" = "$SDK_SRC_VERSION" ] \
    || die "sdk crt: the framework pins SDK $(lock_value sdk.version), this step is for $SDK_SRC_VERSION"
  ensure_sdk
  echo "building the payload SDK's crt1.o with firmware 14.x"
  rm -rf "$CRT"
  git init -q "$CRT/src" && git -C "$CRT/src" fetch -q --depth 1 "$SDK_SRC_URL" "$SDK_SRC_REV" \
    && git -C "$CRT/src" checkout -q --detach "$SDK_SRC_REV" \
    || die "sdk crt: cannot fetch commit $SDK_SRC_REV from $SDK_SRC_URL"
  perl - "$CRT/src/crt/kernel.c" <<'PERL' || die "sdk crt: the end of the firmware table was not found exactly once in crt/kernel.c"
my ($file) = @ARGV;
local $/;
open(my $in, '<', $file) or die "cannot read $file\n";
my $source = <$in>;
close $in;
my $entry = <<'C';
  case 0x14000000:
  case 0x14100000:
  case 0x14200000:
  case 0x14220000:
  case 0x14230000:
  case 0x14400000:
  case 0x14420000:
    KERNEL_ADDRESS_TEXT_BASE        = KERNEL_ADDRESS_DATA_BASE - 0x0CE0000;
    KERNEL_ADDRESS_ALLPROC          = KERNEL_ADDRESS_DATA_BASE + 0x28D9EA0;
    KERNEL_ADDRESS_SECURITY_FLAGS   = KERNEL_ADDRESS_DATA_BASE + 0x0DA4064;
    KERNEL_ADDRESS_ROOTVNODE        = KERNEL_ADDRESS_DATA_BASE + 0x315B510;
    KERNEL_ADDRESS_BUS_DATA_DEVICES = KERNEL_ADDRESS_DATA_BASE + 0x20A8878;
    KERNEL_OFFSET_VMSPACE_P_ROOT    = 0x1d0;
    KERNEL_OFFSET_VMSPACE_VM_PMAP   = 0x2e8;
    break;

C
exit 3 if index($source, 'case 0x14') >= 0;
my $count = ($source =~ s/^(?=  default:\n    return -ENOSYS;\n)/$entry/mg);
exit 3 unless $count && $count == 1;
open(my $out, '>', $file) or die "cannot write $file\n";
print $out $source;
close $out or die "cannot write $file\n";
PERL
  (
    unset DESTDIR CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBS CPATH C_INCLUDE_PATH LIBRARY_PATH
    make -C "$CRT/src/crt" LLVM_CONFIG="$LLVM_BIN/llvm-config" crt1.o >"$CRT/build.log" 2>&1
  ) || die "sdk crt: the build failed; see $CRT/build.log"
  cp "$CRT/src/crt/crt1.o" "$CRT1" || die "sdk crt: cannot replace $CRT1"
  { printf '%s\n' "$CRT_INPUTS"; printf 'crt1.o %s\n' "$(sha256_of "$CRT1")"; } > "$CRT/.complete"
  crt_built || die "sdk crt: $CRT1 does not match its stamp after the build"
fi

# --- data-root patch: the framework writes its cache and app.log under /data/patch-radar ---
# The files are restored first, so a checkout patched for the old data folder (/data/updates-helper)
# is upgraded too; the second name in the pattern covers a restore that left it in place.
git -C "$R" checkout -- "${PATCHED_FILES[@]}"
for f in "${PATCHED_FILES[@]}"; do
  perl -pi -e 's{/data/(?:ps5-react|updates-helper)}{/data/patch-radar}g' "$R/$f"
done

# The patches below are applied once, recognised by marker comments. The markers keep the text
# "updates-helper:" (the project's earlier name) so that checkouts patched before the rename stay
# recognised and are never patched twice.

# --- utc-offset patch (v2): DeviceInfo.utcOffsetMinutes, the local time's offset from UTC ---------
# The runtime has no Date objects, so the app cannot tell the console's local time; this reports the
# offset (minutes east of UTC, summer time included; null when unknown) for the header clock. PS5: the
# console's own conversion, sceKernelConvertUtcToLocaltime, imported from libkernel like the other
# kernel calls the framework makes, and libc's localtime as a second witness; both logged. The desktop
# preview: the Mac's zone (localtime_r, tm_gmtoff). Asked on every DeviceInfo.get(), so a summer-time
# switch shows at the next call.
# v2: v1 looked the conversion up through the framework's OptionalSymbol (dlopen of a module name,
# dlsym), which found nothing on firmware 13.60, not even sceKernelGetHwModelName. The import adds no
# load condition: the title's own sce_module/libc.prx imports the same function from libkernel.
# This runs before the numeric-firmware patch, which shares two of these files: a file that lacks the
# v2 marker is patched from its pristine text (git HEAD of the pinned checkout), so a checkout with v1
# is upgraded in place, and the numeric-firmware patch below then finds its marker gone and applies
# itself again. Every piece of source this patch replaces must be there exactly once, or no file is
# written.
UTC_FILES=(native/shared/host_api.hpp native/shared/host_api.cpp native/ps5/host_platform.cpp native/desktop/host_platform.cpp)
UTC_MARKER='updates-helper: utc offset v2'
utc_patched() {
  local f
  for f in "${UTC_FILES[@]}"; do grep -qF "$UTC_MARKER" "$R/$f" 2>/dev/null || return 1; done
}
if ! utc_patched; then
  UTC_PRISTINE=$(mktemp -d)
  for f in "${UTC_FILES[@]}"; do
    [ -f "$R/$f" ] || { rm -rf "$UTC_PRISTINE"; die "utc-offset patch: $R/$f is missing (framework changed)"; }
    mkdir -p "$UTC_PRISTINE/$(dirname "$f")"
    git -C "$R" show "HEAD:$f" > "$UTC_PRISTINE/$f" \
      || { rm -rf "$UTC_PRISTINE"; die "utc-offset patch: cannot read the pristine $f from $R (not the pinned git checkout?)"; }
  done
  perl - "$UTC_MARKER" "$UTC_PRISTINE" "$R" "${UTC_FILES[@]}" <<'PERL' || { rm -rf "$UTC_PRISTINE"; die "utc-offset patch: the expected lines were not found in ${UTC_FILES[*]} (framework changed); the files were left as they were"; }
my ($marker, $pristine_dir, $root, $header_rel, $api_rel, $ps5_rel, $desktop_rel) = @ARGV;
my %edits;

# --- native/shared/host_api.hpp: the field, after the firmware ---
my $field_anchor = "  int cpu_temperature = -1;";
my $field = <<'CPP';
  // updates-helper: utc offset v2. Minutes east of UTC of the local time now, summer time included
  // (60 in CET, 120 in CEST); kUnknownUtcOffset when it cannot be told (null in JavaScript).
  static constexpr int kUnknownUtcOffset = INT32_MIN;
  int utc_offset_minutes = kUnknownUtcOffset;
CPP
$edits{$header_rel} = [[$field_anchor, $field . $field_anchor]];

# --- native/shared/host_api.cpp: DeviceInfo.get().utcOffsetMinutes ---
my $js_anchor = qq{  JS_SetPropertyStr(ctx, object, "consoleId", known(ctx, info.console_id));\n};
my $js_field = <<'CPP';
  // updates-helper: utc offset v2.
  JS_SetPropertyStr(ctx, object, "utcOffsetMinutes", info.utc_offset_minutes == host::DeviceInfo::kUnknownUtcOffset
                                                          ? JS_NULL : JS_NewInt32(ctx, info.utc_offset_minutes));
CPP
$edits{$api_rel} = [[$js_anchor, $js_anchor . $js_field]];

# --- native/ps5/host_platform.cpp: the two witnesses ---
my $function = "void device_info(DeviceInfo& info) {\n";
my $helpers = <<'CPP';
// updates-helper: utc offset v2. The console's conversion of an instant to its local clock, the clock
// games show, summer time included (phantomptr/ps5upload calls it with these four arguments). Imported
// from libkernel like the calls above: the title's sce_module/libc.prx imports it from there as well,
// so it is there wherever the title starts. The two trailing outputs are laid out differently in the
// descriptions there are (a 16-byte timesec, a 4- or 8-byte dst), so they get oversized zeroed buffers
// and only `local` is used.
extern "C" int sceKernelConvertUtcToLocaltime(std::time_t utc, std::time_t* local, void* timesec, void* dst_sec);

namespace {
// updates-helper: utc offset v2. The local time's offset from UTC, from two witnesses: the console's
// conversion above, and libc's localtime (the system libc's, whose own libc.prx imports that same
// conversion), read from its date and time fields only. The conversion is used when it answers; the
// log line says which one answered and whether the other agreed. Asked on every call, so a summer-time
// switch or a new zone shows at the next DeviceInfo.get(); logged at the first call and again whenever
// what was read changes.

// Seconds east of UTC as whole minutes within -14:00..+14:00, or DeviceInfo::kUnknownUtcOffset.
int utc_offset_from_seconds(long long seconds) {
  if (seconds % 60 != 0 || seconds < -14LL * 3600 || seconds > 14LL * 3600) return DeviceInfo::kUnknownUtcOffset;
  return static_cast<int>(seconds / 60);
}

// Days from 1970-01-01 to a date of the Gregorian calendar (month 1..12).
long long days_from_civil(long long year, int month, int day) {
  year -= month <= 2 ? 1 : 0;
  const long long era = (year >= 0 ? year : year - 399) / 400;
  const long long year_of_era = year - era * 400;
  const long long day_of_year = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + day - 1;
  const long long day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
  return era * 146097 + day_of_era - 719468;
}

int utc_offset_minutes() {
  constexpr int unknown = DeviceInfo::kUnknownUtcOffset;
  const std::time_t now = std::time(nullptr);
  alignas(16) unsigned char timesec[64] = {}, dst_sec[64] = {};
  std::time_t local = 0;
  const int convert_rc = sceKernelConvertUtcToLocaltime(now, &local, timesec, dst_sec);
  const long long convert_seconds = static_cast<long long>(local) - static_cast<long long>(now);
  const int converted = convert_rc == 0 ? utc_offset_from_seconds(convert_seconds) : unknown;
  std::tm fields{};
  const bool libc_ok = localtime_r(&now, &fields) != nullptr;
  const long long libc_seconds = libc_ok
    ? days_from_civil(fields.tm_year + 1900LL, fields.tm_mon + 1, fields.tm_mday) * 86400 + fields.tm_hour * 3600LL +
        fields.tm_min * 60LL + fields.tm_sec - static_cast<long long>(now)
    : 0;
  const int from_libc = libc_ok ? utc_offset_from_seconds(libc_seconds) : unknown;
  const int chosen = converted != unknown ? converted : from_libc;

  char line[320], verdict[128];
  if (chosen == unknown) std::snprintf(verdict, sizeof verdict, "unknown");
  else if (chosen == converted)
    std::snprintf(verdict, sizeof verdict, "%+d min from sceKernelConvertUtcToLocaltime (libc localtime %s)", chosen,
                  from_libc == converted ? "agrees" : "disagrees; the conversion is used");
  else std::snprintf(verdict, sizeof verdict, "%+d min from libc localtime (the conversion gave none)", chosen);
  std::snprintf(line, sizeof line,
                "[PS5-REACT] utc offset %s (conversion: rc=0x%08x local-utc=%llds; libc localtime: %s local-utc=%llds)",
                verdict, static_cast<unsigned>(convert_rc), convert_seconds, libc_ok ? "ok" : "failed", libc_seconds);
  static char logged[sizeof line] = "";
  if (std::strcmp(line, logged) != 0) {
    std::snprintf(logged, sizeof logged, "%s", line);
    async_log::write("%s", line);
  }
  return chosen;
}
} // namespace

CPP
my $call_anchor = qq{  std::snprintf(info.console_id, sizeof info.console_id, "%s", console_id());\n};
my $call = "  info.utc_offset_minutes = utc_offset_minutes(); // updates-helper: utc offset v2\n";
$edits{$ps5_rel} = [[$function, $helpers . $function], [$call_anchor, $call_anchor . $call]];

# --- native/desktop/host_platform.cpp: the Mac's own zone ---
my $include_anchor = "#include <cstring>\n\nextern char** environ;\n";
my $include = "#include <cstring>\n#include <ctime> // updates-helper: utc offset v2 (localtime_r)\n\nextern char** environ;\n";
my $desktop_anchor = "  environment_console_id(info.console_id, sizeof info.console_id);\n";
my $desktop_code = <<'CPP';
  // updates-helper: utc offset v2. The Mac's own zone, summer time included, stands in for the console's.
  const std::time_t now = std::time(nullptr);
  std::tm local{};
  if (localtime_r(&now, &local) && local.tm_gmtoff % 60 == 0 && local.tm_gmtoff >= -14L * 3600 &&
      local.tm_gmtoff <= 14L * 3600)
    info.utc_offset_minutes = static_cast<int>(local.tm_gmtoff / 60);
CPP
$edits{$desktop_rel} = [[$include_anchor, $include], [$desktop_anchor, $desktop_anchor . $desktop_code]];

# Each file that lacks the v2 marker is patched from its pristine text; all are written or none.
my %patched;
for my $rel ($header_rel, $api_rel, $ps5_rel, $desktop_rel) {
  local $/;
  open(my $current, '<', "$root/$rel") or die "cannot read $root/$rel\n";
  my $now = <$current>;
  close $current;
  next if index($now, $marker) >= 0;
  open(my $in, '<', "$pristine_dir/$rel") or die "cannot read the pristine $rel\n";
  my $text = <$in>;
  close $in;
  for my $edit (@{$edits{$rel}}) {
    my ($old, $new) = @$edit;
    my $at = index($text, $old);
    exit 3 if $at < 0 || index($text, $old, $at + 1) >= 0;
    substr($text, $at, length $old) = $new;
  }
  $patched{"$root/$rel"} = $text;
}
for my $file (sort keys %patched) {
  open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
  print $out $patched{$file};
  close $out or die "cannot write $file.patching\n";
}
for my $file (sort keys %patched) {
  rename("$file.patching", $file) or die "cannot replace $file\n";
}
PERL
  rm -rf "$UTC_PRISTINE"
  utc_patched || die "utc-offset patch: ${UTC_FILES[*]} in $R are still not at v2"
fi

# --- numeric-firmware patch (v2): DeviceInfo.firmware is the console's own firmware version ---
# sceKernelGetSystemSwVersion, which the framework asks, answers with another version line
# (13.590.001 on firmware 13.60.00.07; 12.590.001 on 11.60), so it is only the last resort. The
# patch asks sceKernelGetProsperoSystemSwVersion and the sysctl kern.sdk_version, reads the branch
# in kern.version as a third witness, and reports "<firmware> (sw .., pro .., sdk .., kern ..)".
# It applies to a pristine checkout and to one that carries the first version of this patch. Applied
# once (marker comment); each piece of source it replaces must be there exactly once, or no file is
# written.
FIRMWARE_FILE=$R/native/ps5/host_platform.cpp
FIRMWARE_HEADER=$R/native/shared/host_api.hpp
FIRMWARE_MARKER='updates-helper: numeric firmware v2'
if ! grep -qF "$FIRMWARE_MARKER" "$FIRMWARE_FILE" 2>/dev/null || ! grep -qF "$FIRMWARE_MARKER" "$FIRMWARE_HEADER" 2>/dev/null; then
  [ -f "$FIRMWARE_FILE" ] || die "numeric-firmware patch: $FIRMWARE_FILE is missing (framework changed)"
  [ -f "$FIRMWARE_HEADER" ] || die "numeric-firmware patch: $FIRMWARE_HEADER is missing (framework changed)"
  perl - "$FIRMWARE_MARKER" "$FIRMWARE_FILE" "$FIRMWARE_HEADER" <<'PERL' || die "numeric-firmware patch: the expected lines were not found in $FIRMWARE_FILE or $FIRMWARE_HEADER (framework changed); both files were left as they were"
my ($marker, $source_file, $header_file) = @ARGV;

# What device_info does about the firmware: in the framework, and after the first version of this patch.
my $pristine = q{  SystemSwVersion version{};
  version.size = sizeof version;
  if (sceKernelGetSystemSwVersion(&version) == 0)
    std::snprintf(info.firmware, sizeof info.firmware, "%.*s",
                  static_cast<int>(sizeof version.version_string), version.version_string);
};
my $first_version = q{  SystemSwVersion version{};
  version.size = sizeof version;
  if (sceKernelGetSystemSwVersion(&version) == 0) {
    // updates-helper: numeric firmware. The string is the kernel version (13.590.001 on firmware
    // 13.60.00); the number is the firmware itself: 0x13600007 reads 13.60.00.07.
    if (version.version != 0)
      std::snprintf(info.firmware, sizeof info.firmware, "%02x.%02x.%02x.%02x",
                    (version.version >> 24) & 0xffu, (version.version >> 16) & 0xffu,
                    (version.version >> 8) & 0xffu, version.version & 0xffu);
    else
      std::snprintf(info.firmware, sizeof info.firmware, "%.*s",
                    static_cast<int>(sizeof version.version_string), version.version_string);
  }
};
my $call = q{  // updates-helper: numeric firmware v2 (system_firmware above).
  system_firmware(info.firmware, sizeof info.firmware);
};
my $function = "void device_info(DeviceInfo& info) {\n";
my $helpers = q{namespace {
// updates-helper: numeric firmware v2. The firmware that games are checked against.
// sceKernelGetSystemSwVersion is not it: it answers with another version line (13.590.001 on
// firmware 13.60.00.07, 12.590.001 on 11.60), so it is the last resort here. The console's own
// version comes from sceKernelGetProsperoSystemSwVersion (same 0x28-byte block) and from the sysctl
// kern.sdk_version ({CTL_KERN, 46}); the branch named in kern.version ("releases/13.60") is a third
// witness. Each source is optional: one that is missing or refused is left out.
OptionalSymbol<int (*)(SystemSwVersion*)> prospero_sw_version{"sceKernelGetProsperoSystemSwVersion"};

// A packed version (0x13600007 is 13.60.00.07) counts only when every digit is a decimal one.
bool packed_version(std::uint32_t value) {
  if ((value >> 24) == 0) return false;
  for (int shift = 0; shift < 32; shift += 4)
    if (((value >> shift) & 0xfu) > 9) return false;
  return true;
}

// "13.60.00.07", or the raw number when it is not a packed version.
void version_text(char* out, std::size_t size, std::uint32_t value) {
  if (packed_version(value))
    std::snprintf(out, size, "%02x.%02x.%02x.%02x", (value >> 24) & 0xffu, (value >> 16) & 0xffu,
                  (value >> 8) & 0xffu, value & 0xffu);
  else
    std::snprintf(out, size, "0x%08x", value);
}

// "13.60" from "... r229358/releases/13.60 Jul 17 ...", or "" when the text names no such branch.
void release_branch(const char* build, char* out, std::size_t size) {
  out[0] = '\0';
  const char* at = std::strstr(build, "releases/");
  if (!at) return;
  at += 9;
  const auto digit = [](char c) { return c >= '0' && c <= '9'; };
  std::size_t major = 0;
  while (major < 2 && digit(at[major])) ++major;
  if (major == 0 || at[major] != '.' || !digit(at[major + 1]) || !digit(at[major + 2]) || digit(at[major + 3])) return;
  std::snprintf(out, size, "%.*s", static_cast<int>(major + 3), at);
}

// "<firmware> (sw .., pro .., sdk .., kern ..)": the chosen version, then what each source said.
void resolve_firmware(char* out, std::size_t size) {
  std::uint32_t legacy = 0, prospero = 0, sdk = 0;
  SystemSwVersion block{};
  block.size = sizeof block;
  char legacy_text[sizeof block.version_string + 1] = "";
  if (sceKernelGetSystemSwVersion(&block) == 0) {
    legacy = block.version;
    std::snprintf(legacy_text, sizeof legacy_text, "%.*s",
                  static_cast<int>(sizeof block.version_string), block.version_string);
  }
  if (const auto getter = prospero_sw_version.get()) {
    SystemSwVersion own{};
    own.size = sizeof own;
    if (getter(&own) == 0) prospero = own.version;
  }
  int mib[2] = {CTL_KERN, 46};
  std::uint32_t number = 0;
  std::size_t number_size = sizeof number;
  if (sysctl(mib, 2, &number, &number_size, nullptr, 0) == 0 && number_size == sizeof number) sdk = number;
  // A build text longer than the buffer fails the call but still fills it; the last byte stays 0.
  char build[1024] = "", branch[8] = "";
  std::size_t build_size = sizeof build - 1;
  sysctl_by_name("kern.version", build, &build_size);
  release_branch(build, branch, sizeof branch);

  // The console's own sources first, and the higher of the two (a spoofed kernel reports the
  // higher one, and games are checked against it); then the branch; the other line only when alone.
  const std::uint32_t from_getter = packed_version(prospero) ? prospero : 0;
  const std::uint32_t from_sysctl = packed_version(sdk) ? sdk : 0;
  const std::uint32_t own = from_getter > from_sysctl ? from_getter : from_sysctl;
  char chosen[16] = "";
  if (own) version_text(chosen, sizeof chosen, own);
  else if (*branch) std::snprintf(chosen, sizeof chosen, "%s", branch);
  else if (packed_version(legacy)) version_text(chosen, sizeof chosen, legacy);
  else {
    std::snprintf(out, size, "%s", legacy_text);
    return;
  }

  char witnesses[96] = "", text[16] = "";
  const auto add = [&witnesses](const char* label, const char* value) {
    const std::size_t used = std::strlen(witnesses);
    std::snprintf(witnesses + used, sizeof witnesses - used, "%s%s %s", used ? ", " : "", label, value);
  };
  if (legacy) { version_text(text, sizeof text, legacy); add("sw", text); }
  if (prospero) { version_text(text, sizeof text, prospero); add("pro", text); }
  if (sdk) { version_text(text, sizeof text, sdk); add("sdk", text); }
  if (*branch) add("kern", branch);
  std::snprintf(out, size, "%s (%s)", chosen, witnesses);
}

// The firmware does not change while the title runs: asked once, logged once.
void system_firmware(char* out, std::size_t size) {
  static char resolved[128] = "";
  static bool done = false;
  if (!done) {
    done = true;
    resolve_firmware(resolved, sizeof resolved);
    async_log::write("[PS5-REACT] firmware %s", resolved);
  }
  std::snprintf(out, size, "%s", resolved);
}
} // namespace

};

# file => list of [alternatives of the text to replace, replacement]
my %edits = (
  $source_file => [
    [[$function], $helpers . $function],
    [[$pristine, $first_version], $call],
  ],
  $header_file => [
    [[qq{  char firmware[32] = "";\n}],
     qq{  char firmware[128] = ""; // updates-helper: numeric firmware v2: the version and what each source said\n}],
  ],
);

my %patched;
for my $file ($source_file, $header_file) {
  local $/;
  open(my $in, '<', $file) or die "cannot read $file\n";
  my $text = <$in>;
  close $in;
  next if index($text, $marker) >= 0;
  for my $edit (@{$edits{$file}}) {
    my ($alternatives, $new) = @$edit;
    my @found = grep { index($text, $_) >= 0 } @$alternatives;
    exit 3 if @found != 1 || index($text, $found[0], index($text, $found[0]) + 1) >= 0;
    substr($text, index($text, $found[0]), length $found[0]) = $new;
  }
  $patched{$file} = $text;
}
for my $file (sort keys %patched) {
  open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
  print $out $patched{$file};
  close $out or die "cannot write $file.patching\n";
  rename("$file.patching", $file) or die "cannot replace $file\n";
}
PERL
  grep -qF "$FIRMWARE_MARKER" "$FIRMWARE_FILE" && grep -qF "$FIRMWARE_MARKER" "$FIRMWARE_HEADER" \
    || die "numeric-firmware patch: $FIRMWARE_FILE or $FIRMWARE_HEADER is still unpatched"
fi

# --- request-pool patch: four services for requests answered in memory, so four run at once ---
# The framework has one such service with one network thread, so Http.request calls run one after
# another. Routing only: the download service and the Service class's own work are untouched.
# Applied once (marker comment); every piece of source it replaces must be there exactly once, or
# nothing is written.
POOL_FILE=$R/native/shared/network.cpp
POOL_MARKER='updates-helper: request pool'
if ! grep -qF "$POOL_MARKER" "$POOL_FILE" 2>/dev/null; then
  [ -f "$POOL_FILE" ] || die "request-pool patch: $POOL_FILE is missing (framework changed)"
  perl - "$POOL_FILE" <<'PERL' || die "request-pool patch: the expected lines were not found in $POOL_FILE (framework changed); the file was left as it was"
my ($file) = @ARGV;
local $/;
open(my $in, '<', $file) or die "cannot read $file\n";
my $source = <$in>;
close $in;

my @edits = (
  # 1. Service: a load figure for the routing.
  [q{  bool running() const { return running_; }
}, q{  bool running() const { return running_; }
  // updates-helper: request pool. Tasks still to finish, for picking the least busy pool member. A
  // full queue (finished tasks count until they are polled) reports no room at all.
  unsigned unfinished() {
    std::lock_guard lock(mutex_);
    if (jobs_.size() >= max_jobs) return ~0u;
    unsigned count = 0;
    for (const auto& job : jobs_) if (!job->finalized) ++count;
    return count;
  }
}],
  # 2. The one request service becomes four.
  [q{Service requests{false};
}, q{// updates-helper: request pool. Four of them, each with a network thread of its own, so four tasks
// answered in memory run at once instead of one after another.
std::array<Service, 4> requests{Service{false}, Service{false}, Service{false}, Service{false}};
}],
  # 3. Routing: start, stop, enqueue, cancel and poll cover every pool member.
  [q{// Without the request service, tasks answered in memory queue behind downloads as they did before it.
bool start() {
  if (!service.start()) return false;
  if (!requests.start()) platform_log(("requests share the download thread, theirs did not start: " + requests.error()).c_str());
  return true;
}
void stop() { requests.stop(); service.stop(); }
std::uint32_t enqueue(Request request, std::string& error) {
  Service& target = request.destination.empty() && requests.running() ? requests : service;
  return target.enqueue(std::move(request), error);
}
void cancel(std::uint32_t id) { requests.cancel(id); service.cancel(id); }
std::vector<Snapshot> poll() {
  std::vector<Snapshot> out = service.poll();
  for (Snapshot& snapshot : requests.poll()) out.push_back(std::move(snapshot));
  return out;
}
}, q{// updates-helper: request pool. Without a running pool member, tasks answered in memory queue behind
// downloads as they did before the request service.
bool start() {
  if (!service.start()) return false;
  for (Service& member : requests)
    if (!member.start()) platform_log(("a request service did not start and is left out: " + member.error()).c_str());
  return true;
}
void stop() { for (Service& member : requests) member.stop(); service.stop(); }
std::uint32_t enqueue(Request request, std::string& error) {
  // A task answered in memory goes to the least busy running pool member; the first one wins a tie.
  Service* target = &service;
  if (request.destination.empty()) {
    unsigned least = 0;
    for (Service& member : requests) {
      if (!member.running()) continue;
      const unsigned load = member.unfinished();
      if (target == &service || load < least) { target = &member; least = load; }
    }
  }
  return target->enqueue(std::move(request), error);
}
void cancel(std::uint32_t id) { for (Service& member : requests) member.cancel(id); service.cancel(id); }
std::vector<Snapshot> poll() {
  std::vector<Snapshot> out = service.poll();
  for (Service& member : requests)
    for (Snapshot& snapshot : member.poll()) out.push_back(std::move(snapshot));
  return out;
}
}],
);

for my $edit (@edits) {
  my ($old, $new) = @$edit;
  my $at = index($source, $old);
  exit 3 if $at < 0 || index($source, $old, $at + 1) >= 0;
  substr($source, $at, length $old) = $new;
}
open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
print $out $source;
close $out or die "cannot write $file.patching\n";
rename("$file.patching", $file) or die "cannot replace $file\n";
PERL
  grep -qF "$POOL_MARKER" "$POOL_FILE" || die "request-pool patch: $POOL_FILE is still unpatched"
fi

# --- request-pool stats patch: the pool says in the log what it did -----------------------------
# On the console the four pool members did not make a refresh faster, and nothing in the source says
# why. This adds numbers to the log, and changes nothing else: one line when the pool starts
# ("request pool: N of 4 members running") and a summary every 50 requests or 10 seconds, whichever
# comes first ("request pool: served a/b/c/d, peak overlap K, ..."): how many requests each member
# served, how many ran at the same moment, and where the time of a request went (waiting for a
# member, name lookup, connecting, TLS, the server's answer). No line per request, no addresses.
# Needs the request-pool patch above. Applied once (marker comment); every piece of source it
# replaces must be there exactly once, or nothing is written.
STATS_MARKER='updates-helper: request pool stats'
if ! grep -qF "$STATS_MARKER" "$POOL_FILE" 2>/dev/null; then
  perl - "$POOL_FILE" <<'PERL' || die "request-pool stats patch: the expected lines were not found in $POOL_FILE (framework changed); the file was left as it was"
my ($file) = @ARGV;
local $/;
open(my $in, '<', $file) or die "cannot read $file\n";
my $source = <$in>;
close $in;
my @edits;

# 1. When a task was queued, to tell how long it waited for a pool member.
my $job_old = <<'CPP';
  unsigned retries = 0, splits = 0;
  bool ranged = false, known = false, checkpoint_ready = false, recovering = false;
CPP
my $job_new = $job_old . <<'CPP';
  Clock::time_point queued = Clock::now(); // updates-helper: request pool stats
CPP
push @edits, [$job_old, $job_new];

# 2. The counters, ahead of the class whose network threads fill them.
my $class_old = <<'CPP';
class Service {
public:
CPP
my $class_new = <<'CPP' . $class_old;
// updates-helper: request pool stats. What the pool members did, for the log: how many requests each
// served, how many ran at the same moment and where their time went. Numbers only: no address, no id.
struct PoolStats {
  std::mutex mutex;
  std::array<unsigned, 4> served{};
  unsigned busy = 0, peak = 0, requests = 0, transfers = 0, connections = 0, failed = 0, cancelled = 0;
  // Microseconds, summed over the requests of one line.
  std::uint64_t waited = 0, ran = 0, lookup = 0, connect = 0, tls = 0, answer = 0, total = 0;
  bool open = false;
  Clock::time_point since{};
} pool_stats;

std::uint64_t pool_us(Clock::duration time) {
  const auto us = std::chrono::duration_cast<std::chrono::microseconds>(time).count();
  return us > 0 ? static_cast<std::uint64_t>(us) : 0;
}

// The summary of the requests since the last line, which it closes. Called with the mutex held.
void pool_summary(char* line, std::size_t size, Clock::time_point now) {
  PoolStats& s = pool_stats;
  const auto each = [](std::uint64_t sum, unsigned count) {
    return static_cast<unsigned long long>(count ? sum / count / 1000 : 0);
  };
  std::snprintf(line, size,
    "request pool: served %u/%u/%u/%u, peak overlap %u, %u requests in %llums, work %llums, avg ms wait=%llu run=%llu, "
    "%u transfers avg ms lookup=%llu connect=%llu tls=%llu answer=%llu total=%llu, %u new connections, %u failed, %u cancelled",
    s.served[0], s.served[1], s.served[2], s.served[3], s.peak, s.requests,
    static_cast<unsigned long long>(pool_us(now - s.since) / 1000), static_cast<unsigned long long>(s.ran / 1000),
    each(s.waited, s.requests), each(s.ran, s.requests), s.transfers, each(s.lookup, s.transfers),
    each(s.connect, s.transfers), each(s.tls, s.transfers), each(s.answer, s.transfers), each(s.total, s.transfers),
    s.connections, s.failed, s.cancelled);
  s.served = {};
  s.requests = s.transfers = s.connections = s.failed = s.cancelled = 0;
  s.waited = s.ran = s.lookup = s.connect = s.tls = s.answer = s.total = 0;
  s.peak = s.busy; s.open = false;
}

// A pool member takes up a request that was queued at `queued`.
void pool_began(Clock::time_point queued, Clock::time_point now) {
  char line[400] = "";
  {
    std::lock_guard lock(pool_stats.mutex);
    PoolStats& s = pool_stats;
    // What an earlier run left unreported is not mixed with this one.
    if (s.open && !s.busy && s.requests && now - s.since >= std::chrono::seconds(10)) pool_summary(line, sizeof line, now);
    if (!s.open) { s.open = true; s.since = now; }
    if (++s.busy > s.peak) s.peak = s.busy;
    s.waited += pool_us(now - queued);
  }
  if (*line) platform_log(line);
}

// Pool member `member` is done with the request it took up at `began`.
void pool_ended(unsigned member, Clock::time_point began, bool failed, bool cancelled) {
  const auto now = Clock::now();
  char line[400] = "";
  {
    std::lock_guard lock(pool_stats.mutex);
    PoolStats& s = pool_stats;
    if (!s.open) { s.open = true; s.since = now; }
    if (s.busy) --s.busy;
    if (member < s.served.size()) ++s.served[member];
    ++s.requests; s.ran += pool_us(now - began);
    if (cancelled) ++s.cancelled; else if (failed) ++s.failed;
    if (s.requests >= 50 || now - s.since >= std::chrono::seconds(10)) pool_summary(line, sizeof line, now);
  }
  if (*line) platform_log(line);
}

// One finished transfer of a pool member: where curl says its time went.
void pool_transfer(CURL* curl) {
  curl_off_t lookup = 0, connect = 0, tls = 0, ready = 0, first = 0, total = 0;
  long connections = 0;
  curl_easy_getinfo(curl, CURLINFO_NAMELOOKUP_TIME_T, &lookup);
  curl_easy_getinfo(curl, CURLINFO_CONNECT_TIME_T, &connect);
  curl_easy_getinfo(curl, CURLINFO_APPCONNECT_TIME_T, &tls);
  curl_easy_getinfo(curl, CURLINFO_PRETRANSFER_TIME_T, &ready);
  curl_easy_getinfo(curl, CURLINFO_STARTTRANSFER_TIME_T, &first);
  curl_easy_getinfo(curl, CURLINFO_TOTAL_TIME_T, &total);
  curl_easy_getinfo(curl, CURLINFO_NUM_CONNECTS, &connections);
  const auto span = [](curl_off_t from, curl_off_t to) { return to > from && from >= 0 ? static_cast<std::uint64_t>(to - from) : 0; };
  std::lock_guard lock(pool_stats.mutex);
  PoolStats& s = pool_stats;
  ++s.transfers;
  s.lookup += span(0, lookup); s.connect += span(lookup, connect); s.tls += span(connect, tls);
  s.answer += span(ready, first); s.total += span(0, total);
  if (connections > 0) s.connections += static_cast<unsigned>(connections);
}

// What is left unreported when the pool stops.
void pool_flush() {
  char line[400] = "";
  {
    std::lock_guard lock(pool_stats.mutex);
    if (pool_stats.requests) pool_summary(line, sizeof line, Clock::now());
  }
  if (*line) platform_log(line);
}

CPP
push @edits, [$class_old, $class_new];

# 3. A finished transfer of a pool member hands in its times.
my $done_old = <<'CPP';
        t->result = message->data.result;
        {
          std::lock_guard lock(job->mutex);
          job->snapshot.status = static_cast<int>(t->status);
CPP
my $done_new = <<'CPP';
        t->result = message->data.result;
        if (!files_ && !file) pool_transfer(t->curl); // updates-helper: request pool stats
        {
          std::lock_guard lock(job->mutex);
          job->snapshot.status = static_cast<int>(t->status);
CPP
push @edits, [$done_old, $done_new];

# 4. A pool member counts each request it runs.
my $loop_old = <<'CPP';
    run_job(job);
    if (files_) downloading_file = false;
CPP
my $loop_new = <<'CPP';
    // updates-helper: request pool stats.
    const auto began = Clock::now();
    if (!files_) pool_began(job->queued, began);
    run_job(job);
    if (!files_) pool_ended(static_cast<unsigned>(this - requests.data()), began, job->failed, job->cancelled);
    if (files_) downloading_file = false;
CPP
push @edits, [$loop_old, $loop_new];

# 5. One line at the start: how many members run.
my $start_old = <<'CPP';
  for (Service& member : requests)
    if (!member.start()) platform_log(("a request service did not start and is left out: " + member.error()).c_str());
  return true;
}
CPP
my $start_new = <<'CPP';
  unsigned running = 0;
  for (Service& member : requests) {
    if (member.start()) ++running;
    else platform_log(("a request service did not start and is left out: " + member.error()).c_str());
  }
  // updates-helper: request pool stats.
  platform_log(("request pool: " + std::to_string(running) + " of " + std::to_string(requests.size()) + " members running").c_str());
  return true;
}
CPP
push @edits, [$start_old, $start_new];

# 6. The rest is reported when the pool stops.
my $stop_old = <<'CPP';
void stop() { for (Service& member : requests) member.stop(); service.stop(); }
CPP
my $stop_new = <<'CPP';
void stop() { for (Service& member : requests) member.stop(); pool_flush(); service.stop(); }
CPP
push @edits, [$stop_old, $stop_new];

for my $edit (@edits) {
  my ($old, $new) = @$edit;
  my $at = index($source, $old);
  exit 3 if $at < 0 || index($source, $old, $at + 1) >= 0;
  substr($source, $at, length $old) = $new;
}
open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
print $out $source;
close $out or die "cannot write $file.patching\n";
rename("$file.patching", $file) or die "cannot replace $file\n";
PERL
  grep -qF "$STATS_MARKER" "$POOL_FILE" || die "request-pool stats patch: $POOL_FILE is still unpatched"
fi

# --- request-pool size patch: the pool's width is one constant, REQUEST_POOL_SIZE members ----------
# The two patches above make four members (four in several places). This turns that into one
# constant, request_pool_size, and the stats line into one that prints any number of members. The
# size matches the JS client's total width, so a request it sends never waits for a member. A
# checkout patched by this step for another size gets the new number in place; one with the
# four-member code is upgraded; anything else stops the setup with the file left as it was.
# scripts/build.sh reads REQUEST_POOL_SIZE from this file.
REQUEST_POOL_SIZE=8
SIZE_MARKER='updates-helper: request pool size'
SIZE_LINE="constexpr std::size_t request_pool_size = $REQUEST_POOL_SIZE; // $SIZE_MARKER."
if ! grep -qxF "$SIZE_LINE" "$POOL_FILE" 2>/dev/null; then
  perl - "$POOL_FILE" "$REQUEST_POOL_SIZE" "$SIZE_MARKER" <<'PERL' || die "request-pool size patch: neither the four-member pool of the request-pool patches nor an earlier size line was found exactly once in $POOL_FILE (framework changed); the file was left as it was"
my ($file, $size, $marker) = @ARGV;
local $/;
open(my $in, '<', $file) or die "cannot read $file\n";
my $source = <$in>;
close $in;
my $line = "constexpr std::size_t request_pool_size = $size; // $marker.";

my @found;
while ($source =~ /^constexpr std::size_t request_pool_size = (\d+); \/\/ \Q$marker\E\.$/mg) {
  push @found, [$-[0], $+[0] - $-[0]];
}
if (@found) {
  # Patched before for another size: only the number changes.
  exit 3 if @found != 1;
  substr($source, $found[0][0], $found[0][1]) = $line;
} else {
  my @edits;
  # 1. std::index_sequence, for building the pool at any size.
  push @edits, ["#include <unistd.h>\n", "#include <unistd.h>\n#include <utility> // $marker (std::index_sequence)\n"];
  # 2. The constant, ahead of the stats that count per member.
  my $stats_anchor = "// updates-helper: request pool stats. What the pool members did, for the log: how many requests each\n";
  push @edits, [$stats_anchor, <<"CPP" . $stats_anchor];
// $marker. How many request services (pool members) run the tasks answered in memory,
// each with a network thread, a curl multi handle and a connection cache of its own. As wide as the
// app's JS client is in total, so a request it sends never waits here for a member.
$line

CPP
  # 3. The stats count one entry per member.
  push @edits, ["  std::array<unsigned, 4> served{};\n", "  std::array<unsigned, request_pool_size> served{};\n"];
  # 4. The stats line prints however many members there are.
  push @edits, [qq{  std::snprintf(line, size,\n    "request pool: served %u/%u/%u/%u, peak overlap %u, }, <<"CPP" . qq{  std::snprintf(line, size,\n    "request pool: served %s, peak overlap %u, }];
  // $marker. "a/b/c/...": the requests each member served, at most 11 characters a member.
  char served[request_pool_size * 11 + 1] = "";
  for (std::size_t i = 0, used = 0; i < s.served.size(); ++i)
    used += static_cast<std::size_t>(std::snprintf(served + used, sizeof served - used, "%s%u", i ? "/" : "", s.served[i]));
CPP
  push @edits, ["    s.served[0], s.served[1], s.served[2], s.served[3], s.peak, s.requests,\n", "    served, s.peak, s.requests,\n"];
  # 5. The pool itself, request_pool_size members (a Service can be neither copied nor moved).
  push @edits, [<<'CPP', <<"CPP"];
// updates-helper: request pool. Four of them, each with a network thread of its own, so four tasks
// answered in memory run at once instead of one after another.
std::array<Service, 4> requests{Service{false}, Service{false}, Service{false}, Service{false}};
CPP
// updates-helper: request pool. request_pool_size of them, each with a network thread of its own, so
// that many tasks answered in memory run at once instead of one after another.
// $marker. Built in place for any size: a Service can be neither copied nor moved.
template <std::size_t... Member> std::array<Service, sizeof...(Member)> make_request_pool(std::index_sequence<Member...>) {
  return {((void)Member, Service{false})...};
}
std::array<Service, request_pool_size> requests = make_request_pool(std::make_index_sequence<request_pool_size>{});
CPP
  for my $edit (@edits) {
    my ($old, $new) = @$edit;
    my $at = index($source, $old);
    exit 3 if $at < 0 || index($source, $old, $at + 1) >= 0;
    substr($source, $at, length $old) = $new;
  }
}
open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
print $out $source;
close $out or die "cannot write $file.patching\n";
rename("$file.patching", $file) or die "cannot replace $file\n";
PERL
  grep -qxF "$SIZE_LINE" "$POOL_FILE" || die "request-pool size patch: $POOL_FILE does not set $REQUEST_POOL_SIZE members after patching"
fi

# --- sound-loop patch (v2): Sound.loop(name, {volume}) and Sound.stopLoop() for menu music -------
# The framework plays only short one-shot WAVs (at most 10 s, no loop, no stop). This adds a looping
# clip on the mixer's two music streams ("decks"): a feeder thread of its own keeps about 5.5 s of the
# clip buffered ahead of the audio thread and wraps at the clip's end, so the loop stays sample-exact
# while the JavaScript/render thread stalls. stopLoop fades out over 20 ms. A clip whose name ends in
# ".loop" (file *.loop.wav) may be up to 60 s long (other WAVs keep the 10 s cap) and is not converted
# to floats at start, so it costs its baked 16-bit samples only. Sound.setVolume (the master volume)
# applies to the loop as well.
# v2: the two deck rings are made once and reused (a deck is reused only once the mixer has read its
# ring empty, so no stale frame and no partial fade can reach the new loop); a failed mixer command
# leaves the playing loop as it was; the bundler and the native code tell a loop clip by the same
# case-sensitive name; the feeder thread sleeps while no loop plays.
# Upgrade: a file that lacks the v2 marker is patched from its pristine text (git HEAD of the pinned
# checkout), so a checkout that carries the first version of this patch is upgraded in place. Every
# piece of source the patch replaces must be there exactly once, or no file is written.
LOOP_FILES=(native/shared/sound_api.cpp runtime/js/native.js tools/bundle.mjs)
LOOP_MARKER='updates-helper: sound loop v2'
loop_patched() {
  local f
  for f in "${LOOP_FILES[@]}"; do grep -qF "$LOOP_MARKER" "$R/$f" 2>/dev/null || return 1; done
}
if ! loop_patched; then
  LOOP_PRISTINE=$(mktemp -d)
  for f in "${LOOP_FILES[@]}"; do
    [ -f "$R/$f" ] || { rm -rf "$LOOP_PRISTINE"; die "sound-loop patch: $R/$f is missing (framework changed)"; }
    git -C "$R" show "HEAD:$f" > "$LOOP_PRISTINE/$(basename "$f")" \
      || { rm -rf "$LOOP_PRISTINE"; die "sound-loop patch: cannot read the pristine $f from $R (not the pinned git checkout?)"; }
  done
  perl - "$LOOP_MARKER" "$LOOP_PRISTINE" "$R" "${LOOP_FILES[@]}" <<'PERL' || { rm -rf "$LOOP_PRISTINE"; die "sound-loop patch: the expected lines were not found in ${LOOP_FILES[*]} (framework changed); the files were left as they were"; }
my ($marker, $pristine_dir, $root, $source_rel, $js_rel, $bundler_rel) = @ARGV;
my %edits;

# --- native/shared/sound_api.cpp ---
my $includes_old = <<'CPP';
#include "audio/mixer.hpp"
#include <cstdint>
#include <cstring>
#include <ctime>
#include <vector>
CPP
my $includes_new = <<'CPP';
#include "audio/mixer.hpp"
#include "audio/stream_ring.hpp"
#include "thread_name.hpp"
#include "worker_thread.hpp"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

namespace network { void platform_log(const char* line); } // updates-helper: sound loop v2 (the PS5 log)
CPP
my $struct_old = <<'CPP';
  const char* name;
  std::vector<float> samples; // interleaved stereo, the layout the mixer reads
CPP
my $struct_new = <<'CPP';
  const char* name;
  const BakedSound* baked = nullptr; // updates-helper: sound loop v2 (the loop reads the baked samples)
  std::vector<float> samples; // interleaved stereo, the layout the mixer reads
CPP
my $loop_anchor = <<'CPP';
JSValue set_volume(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
CPP
my $loop_code = <<'CPP';
// updates-helper: sound loop v2. Sound.loop(name, volume) plays a baked clip over and over, sample-exact,
// on one of the mixer's two music streams ("decks"); a new loop starts on the other deck while the old
// one fades out. Sound.stopLoop() fades it out (20 ms). A feeder thread of its own refills the playing
// deck's ring from the baked samples every 10 ms and wraps at the clip's end; the ring holds 5.46 s, so
// neither a stalled JavaScript/render frame nor a late feeder wake-up leaves the audio thread without
// frames. The feeder sleeps while no loop plays.
// The two rings are made at the first loop(), stay attached to their streams and are freed only by
// ps5_react_stop_sound, after the audio thread and the feeder have stopped. A deck is reused only once
// the mixer has read its ring empty (its loop stopped about 5.5 s of audio earlier, and its 20 ms fade
// ran out long before): only the mixer may drop frames from a ring it reads, so this is what keeps stale
// frames out of a new loop. loop() returns false while both decks are busy (on, off, on, off, on within
// about 5 s) or when the mixer's command queue is full; the loop that plays then plays on.
// The master volume (Sound.setVolume) applies to the loop as well; the loop's own gain is `volume`.
constexpr std::size_t kLoopRingFrames = std::size_t{1} << 18; // 5.46 s at 48 kHz, 2 MiB of floats
constexpr float kLoopFadeIn = 0.01f, kLoopFadeOut = 0.02f;
constexpr int kLoopDecks = static_cast<int>(hui::audio::Mixer::kStreams);

// A clip imported as <name>.loop.wav is named "<name>.loop": it is only looped, never converted.
// tools/bundle.mjs tells it by the same case-sensitive test.
bool is_loop_clip(const char* name) {
  const std::size_t length = std::strlen(name);
  return length >= 5 && !std::strcmp(name + length - 5, ".loop");
}

struct LoopFeed {
  hui::audio::StreamRing* ring = nullptr; // the ring being filled; nullptr while no loop plays
  const BakedSound* clip = nullptr;
  const char* name = "";
  double position = 0;      // frames into the clip
  double step = 1;          // the clip's rate over the mixer's (1 for a 48 kHz clip: exact samples)
  std::uint64_t fed = 0;    // frames written since the loop started
  std::size_t lowest = 0;   // fewest frames found buffered when the feeder woke
  std::uint64_t underruns_at_start = 0;
};
std::mutex loop_mutex;               // guards loop_feed and loop_feeding
std::condition_variable loop_wake;   // the feeder waits on it while no loop plays
LoopFeed loop_feed;
bool loop_feeding = false;           // the feeder thread runs
WorkerThread loop_feeder;
// The JavaScript thread's own state.
std::unique_ptr<hui::audio::StreamRing> loop_rings[kLoopDecks];
bool loop_attached[kLoopDecks] = {}; // the mixer was given the ring (it reads it from then on)
int loop_deck = -1, loop_last_deck = 1; // the deck the loop plays on (-1: none), the one used last

void loop_log(const char* line) {
  network::platform_log(line);
#ifndef PROSPERO
  std::fprintf(stderr, "[sound] %s\n", line);
#endif
}

// Writes up to `frames` frames of the feed's clip into its ring, wrapping at the clip's end. Only the
// ring's one producer calls it: the feeder (loop_mutex held) or loop() on a deck nobody feeds.
std::size_t loop_fill(LoopFeed& feed, std::size_t frames) {
  const BakedSound& clip = *feed.clip;
  float chunk[512 * 2];
  std::size_t done = 0;
  while (done < frames) {
    const std::size_t count = std::min<std::size_t>({frames - done, 512, feed.ring->space()});
    if (!count) break;
    for (std::size_t i = 0; i < count; ++i) {
      const auto a = static_cast<std::uint32_t>(feed.position);
      const std::uint32_t b = a + 1 < clip.frames ? a + 1 : 0;
      const float fraction = static_cast<float>(feed.position - a);
      for (std::uint32_t channel = 0; channel < 2; ++channel) {
        const std::uint32_t source = clip.channels == 2 ? channel : 0;
        const float x = clip.samples[std::size_t{a} * clip.channels + source] / 32768.0f;
        const float y = clip.samples[std::size_t{b} * clip.channels + source] / 32768.0f;
        chunk[i * 2 + channel] = fraction > 0.0f ? x + (y - x) * fraction : x;
      }
      feed.position += feed.step;
      if (feed.position >= clip.frames) feed.position -= clip.frames;
    }
    feed.ring->write(chunk, count);
    done += count;
  }
  feed.fed += done;
  return done;
}

// With loop_mutex held: one log line about the loop that ends; then no loop is fed.
void loop_end_locked() {
  LoopFeed& feed = loop_feed;
  if (!feed.ring) return;
  char line[256];
  std::snprintf(line, sizeof line,
    "sound loop %s: %llu frames fed (%.2f passes), fewest buffered %.2f s, mixer underrun grains %llu",
    feed.name, static_cast<unsigned long long>(feed.fed),
    static_cast<double>(feed.fed) * feed.step / feed.clip->frames,
    static_cast<double>(feed.lowest) / hui::audio::kSampleRate,
    static_cast<unsigned long long>(mixer.stream_underruns() - feed.underruns_at_start));
  loop_log(line);
  feed = LoopFeed{};
}

void loop_feed_thread() {
  name_thread("sound-loop");
  std::unique_lock lock(loop_mutex);
  for (;;) {
    loop_wake.wait(lock, [] { return loop_feed.ring != nullptr || !loop_feeding; });
    if (!loop_feeding) return;
    loop_feed.lowest = std::min(loop_feed.lowest, loop_feed.ring->available());
    loop_fill(loop_feed, loop_feed.ring->space());
    lock.unlock();
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
    lock.lock();
  }
}

// A deck may take a new loop when nothing feeds it and the mixer has read its ring empty.
bool loop_deck_free(int deck) {
  return deck != loop_deck && (!loop_attached[deck] || loop_rings[deck]->available() == 0);
}

JSValue loop(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
  if (argc < 2) return JS_ThrowTypeError(ctx, "sound.loop: expected name and volume");
  double volume = 0;
  if (JS_ToFloat64(ctx, &volume, argv[1])) return JS_EXCEPTION;
  const char* name = JS_ToCString(ctx, argv[0]);
  if (!name) return JS_EXCEPTION;
  Sound* sound = nullptr;
  for (Sound& candidate : sounds) if (!std::strcmp(candidate.name, name)) sound = &candidate;
  if (!sound) {
    const JSValue error = JS_ThrowPlainError(ctx, "sound.loop %s: no imported .wav has this name", name);
    JS_FreeCString(ctx, name);
    return error;
  }
  JS_FreeCString(ctx, name);
  if (!audio || !sound->baked || sound->baked->frames < 2) return JS_NewBool(ctx, false);
  if (!loop_rings[0])
    for (auto& ring : loop_rings) ring = std::make_unique<hui::audio::StreamRing>(kLoopRingFrames);
  {
    std::lock_guard lock(loop_mutex);
    if (!loop_feeding) {
      loop_feeding = true;
      if (!loop_feeder.start(loop_feed_thread, 256 * 1024)) {
        loop_feeding = false;
        return JS_NewBool(ctx, false);
      }
    }
  }
  int deck = -1;
  for (const int candidate : {loop_last_deck ^ 1, loop_last_deck})
    if (deck < 0 && loop_deck_free(candidate)) deck = candidate;
  if (deck < 0) return JS_NewBool(ctx, false);
  const auto slot = static_cast<std::size_t>(deck);
  // Nobody feeds this deck and its ring is empty: this thread is its one producer until the hand-over.
  LoopFeed next;
  next.ring = loop_rings[deck].get();
  next.clip = sound->baked;
  next.name = sound->name;
  next.step = static_cast<double>(sound->baked->rate) / hui::audio::kSampleRate;
  next.lowest = kLoopRingFrames;
  next.underruns_at_start = mixer.stream_underruns();
  loop_fill(next, kLoopRingFrames); // the whole ring, before the new loop is heard
  // Every command is posted before anything changes here; one that does not fit leaves the playing
  // loop as it was, and the frames just written drain unheard (gain 0) like any stopped loop.
  if (!loop_attached[deck]) {
    if (!mixer.swap_stream(slot, next.ring)) {
      next.ring->drain(); // the mixer never had this ring, so this thread may drop what it wrote
      return JS_NewBool(ctx, false);
    }
    loop_attached[deck] = true;
  }
  if (loop_deck >= 0 && !mixer.set_stream_gain(static_cast<std::size_t>(loop_deck), 0, kLoopFadeOut))
    return JS_NewBool(ctx, false);
  const bool started = mixer.set_stream_gain(slot, static_cast<float>(clamp(volume, 0, 1)), kLoopFadeIn);
  {
    std::lock_guard lock(loop_mutex);
    loop_end_locked();
    if (started) loop_feed = next;
  }
  loop_wake.notify_one();
  // Without the fade-in the old loop is fading out already: then nothing plays.
  loop_deck = started ? deck : -1;
  if (started) loop_last_deck = deck;
  return JS_NewBool(ctx, started);
}

JSValue stop_loop(JSContext* ctx, JSValueConst, int, JSValueConst*) {
  if (!audio || loop_deck < 0) return JS_NewBool(ctx, false);
  // The ring still holds seconds of the clip, so the fade has frames to play; the feeder stops now.
  if (!mixer.set_stream_gain(static_cast<std::size_t>(loop_deck), 0, kLoopFadeOut)) return JS_NewBool(ctx, false);
  {
    std::lock_guard lock(loop_mutex);
    loop_end_locked();
  }
  loop_deck = -1;
  return JS_NewBool(ctx, true);
}

CPP
my $convert_old = <<'CPP';
    sound.name = baked.name;
CPP
my $convert_new = <<'CPP';
    sound.name = baked.name;
    // updates-helper: sound loop v2. A loop clip is only looped, straight from its baked samples, so it
    // is not converted here (that would cost 8 bytes of RAM per frame).
    sound.baked = &baked;
    if (is_loop_clip(baked.name)) {
      sound.clip = {};
      sound.pitch = 1;
      sound.duration_us = 0;
      continue;
    }
CPP
my $stop_old = <<'CPP';
void ps5_react_stop_sound() {
  if (audio) host::stop_audio();
  audio = false;
  sounds.clear();
}
CPP
my $stop_new = <<'CPP';
void ps5_react_stop_sound() {
  // updates-helper: sound loop v2. Silence and detach the music streams, stop the audio thread, then
  // the feeder, and only then free the two rings.
  if (audio)
    for (std::size_t slot = 0; slot < hui::audio::Mixer::kStreams; ++slot) {
      mixer.set_stream_gain(slot, 0, 0);
      mixer.swap_stream(slot, nullptr);
    }
  if (audio) host::stop_audio();
  for (std::size_t slot = 0; slot < hui::audio::Mixer::kStreams; ++slot) mixer.attach_stream(slot, nullptr);
  {
    std::lock_guard lock(loop_mutex);
    loop_end_locked();
    loop_feeding = false;
  }
  loop_wake.notify_all();
  loop_feeder.join();
  for (auto& ring : loop_rings) ring.reset();
  for (bool& attached : loop_attached) attached = false;
  loop_deck = -1;
  loop_last_deck = 1;
  audio = false;
  sounds.clear();
}
CPP
my $api_old = <<'CPP';
  JS_SetPropertyStr(ctx, out, "setVolume", JS_NewCFunction(ctx, set_volume, "setVolume", 1));
CPP
my $api_new = <<'CPP';
  JS_SetPropertyStr(ctx, out, "setVolume", JS_NewCFunction(ctx, set_volume, "setVolume", 1));
  // updates-helper: sound loop v2.
  JS_SetPropertyStr(ctx, out, "loop", JS_NewCFunction(ctx, loop, "loop", 2));
  JS_SetPropertyStr(ctx, out, "stopLoop", JS_NewCFunction(ctx, stop_loop, "stopLoop", 0));
CPP
$edits{$source_rel} = [
  [$includes_old, $includes_new],
  [$struct_old, $struct_new],
  [$loop_anchor, $loop_code . $loop_anchor],
  [$convert_old, $convert_new],
  [$stop_old, $stop_new],
  [$api_old, $api_new],
];

# --- runtime/js/native.js ---
my $js_old = <<'JS';
  setVolume: volume => host().sound.setVolume(volume),
};
JS
my $js_new = <<'JS';
  setVolume: volume => host().sound.setVolume(volume),
  /**
   * updates-helper: sound loop v2. Loops a baked clip sample-exact (music: import it as *.loop.wav,
   * up to 60 s), replacing a loop that already plays. Sound.setVolume applies to it as well.
   * @param {string} name @param {{volume?: number}} [options] volume 0..1
   * @returns {boolean} whether it started; false without an audio output, and while the two music
   * streams still play out loops stopped under about 5 s ago
   */
  loop: (name, {volume = 1} = {}) => {
    const sound = host().sound;
    return typeof sound.loop === 'function' ? sound.loop(name, volume) : false;
  },
  /** Fades the loop out (20 ms). @returns {boolean} whether a loop was playing */
  stopLoop: () => {
    const sound = host().sound;
    return typeof sound.stopLoop === 'function' ? sound.stopLoop() : false;
  },
};
JS
$edits{$js_rel} = [[$js_old, $js_new]];

# --- tools/bundle.mjs ---
my $cap_old = <<'JS';
  if (samples.length < channels * 2 || samples.length > 10 * rate * channels) {
    throw new Error('expected between 2 frames and 10 seconds of audio');
JS
my $cap_new = <<'JS';
  // updates-helper: sound loop v2. Music for Sound.loop is a clip whose name (the file name without
  // .wav) ends in ".loop", case-sensitive as in native/shared/sound_api.cpp: up to 60 s.
  const loop = basename(path).replace(/\.[^.]+$/, '').endsWith('.loop');
  const seconds = loop ? 60 : 10;
  if (loop && rate !== 48000) {
    console.warn(`warning: ${path}: ${rate} Hz loop clip is resampled at run time, not sample-exact (use 48000 Hz)`);
  }
  if (samples.length < channels * 2 || samples.length > seconds * rate * channels) {
    throw new Error(`expected between 2 frames and ${seconds} seconds of audio`);
JS
$edits{$bundler_rel} = [[$cap_old, $cap_new]];

# Each file that lacks the marker is patched from its pristine text; all are written or none.
my %patched;
for my $rel ($source_rel, $js_rel, $bundler_rel) {
  local $/;
  open(my $current, '<', "$root/$rel") or die "cannot read $root/$rel\n";
  my $now = <$current>;
  close $current;
  next if index($now, $marker) >= 0;
  my ($name) = $rel =~ m{([^/]+)$};
  open(my $in, '<', "$pristine_dir/$name") or die "cannot read the pristine $rel\n";
  my $text = <$in>;
  close $in;
  for my $edit (@{$edits{$rel}}) {
    my ($old, $new) = @$edit;
    my $at = index($text, $old);
    exit 3 if $at < 0 || index($text, $old, $at + 1) >= 0;
    substr($text, $at, length $old) = $new;
  }
  $patched{"$root/$rel"} = $text;
}
for my $file (sort keys %patched) {
  open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
  print $out $patched{$file};
  close $out or die "cannot write $file.patching\n";
}
for my $file (sort keys %patched) {
  rename("$file.patching", $file) or die "cannot replace $file\n";
}
PERL
  rm -rf "$LOOP_PRISTINE"
  loop_patched || die "sound-loop patch: ${LOOP_FILES[*]} in $R are still not at v2"
fi

# --- client-name patch: every request names the app, PatchRadar/<version> ---------------------
# The framework sends "PS5React/0.1" as the User-Agent of every request, and some sites refuse that
# name. The version comes from app/app.json, so a version bump patches the line again: a line that
# carries the marker with another version is rewritten. A header set from JavaScript is not used
# instead because any custom header turns redirect following off in the framework. The one
# User-Agent line must be there exactly once, as the framework's or as patched here, or the file is
# left as it was.
CLIENT_FILE=$R/native/shared/network.cpp
CLIENT_MARKER='updates-helper: client name'
APP_JSON=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/app/app.json
APP_VERSION=$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version))' "$APP_JSON") \
  || die "client-name patch: cannot read the version from $APP_JSON"
[[ $APP_VERSION =~ ^[0-9]{2}\.[0-9]{3}\.[0-9]{3}$ ]] \
  || die "client-name patch: the version in $APP_JSON is not of the form 01.000.000: $APP_VERSION"
CLIENT_NAME=PatchRadar/$APP_VERSION
if ! grep -qF "set(CURLOPT_USERAGENT, \"$CLIENT_NAME\"); // $CLIENT_MARKER." "$CLIENT_FILE" 2>/dev/null; then
  [ -f "$CLIENT_FILE" ] || die "client-name patch: $CLIENT_FILE is missing (framework changed)"
  perl - "$CLIENT_FILE" "$CLIENT_NAME" "$CLIENT_MARKER" <<'PERL' || die "client-name patch: the framework's User-Agent line (set(CURLOPT_USERAGENT, \"PS5React/0.1\");) was not found exactly once in $CLIENT_FILE (framework changed); the file was left as it was"
my ($file, $name, $marker) = @ARGV;
local $/;
open(my $in, '<', $file) or die "cannot read $file\n";
my $source = <$in>;
close $in;

my @found;
while ($source =~ /^([ \t]*)set\(CURLOPT_USERAGENT, "([^"\n]*)"\);([^\n]*)$/mg) {
  push @found, [$-[0], $+[0] - $-[0], $1, $2, $3];
}
exit 3 if @found != 1;
my ($at, $length, $indent, $old, $rest) = @{$found[0]};
# Only the framework's own line, or one this patch wrote before (any version).
exit 3 unless $old eq 'PS5React/0.1' || index($rest, $marker) >= 0;
my $line = qq{${indent}set(CURLOPT_USERAGENT, "$name"); // $marker. The app's own name, from app/app.json.};
exit 0 if substr($source, $at, $length) eq $line;
substr($source, $at, $length) = $line;
open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
print $out $source;
close $out or die "cannot write $file.patching\n";
rename("$file.patching", $file) or die "cannot replace $file\n";
PERL
  grep -qF "set(CURLOPT_USERAGENT, \"$CLIENT_NAME\"); // $CLIENT_MARKER." "$CLIENT_FILE" \
    || die "client-name patch: $CLIENT_FILE does not name $CLIENT_NAME after patching"
fi

# --- http2 patch (v2): the title speaks HTTP/2 (ALPN over TLS) and links the HTTP/2 libraries -------
# One source site answers every HTTP/1.1 request with 403 and HTTP/2 with 200. The PS5 link takes
# libcurl.a and libnghttp2.a from $H2/out (built above) instead of the pinned libcurl.a without HTTP/2;
# the other network libraries stay the pinned ones. Every request, image load and ranged fetch of the
# framework asks for HTTP/2 (they share one transport setup); downloads to disk stay on HTTP/1.1 (see
# the comment in the patched source). The desktop preview links the Mac's own libcurl (CMake) and is
# not touched.
# v2: a libcurl without HTTP/2 does not fall back by itself: curl_easy_setopt refuses
# CURL_HTTP_VERSION_2TLS (CURLE_UNSUPPORTED_PROTOCOL), and the transport setup would then fail every
# request. The patched source asks for HTTP/1.1 instead when that call is refused. A network.cpp with
# the first version of this patch is upgraded in place; build_ps5.py is the same in both versions.
# Applied once per file (marker comment); every piece of source it replaces must be there exactly
# once, as the framework's or as the first version wrote it, or no file is written.
HTTP2_FILES=(tools/build_ps5.py native/shared/network.cpp)
HTTP2_MARKERS=('updates-helper: http2' 'updates-helper: http2 v2')
http2_patched() {
  local i
  for i in 0 1; do grep -qF "${HTTP2_MARKERS[$i]}" "$R/${HTTP2_FILES[$i]}" 2>/dev/null || return 1; done
}
if ! http2_patched; then
  for f in "${HTTP2_FILES[@]}"; do [ -f "$R/$f" ] || die "http2 patch: $R/$f is missing (framework changed)"; done
  perl - "$R" "${HTTP2_FILES[@]}" "${HTTP2_MARKERS[@]}" <<'PERL' || die "http2 patch: the expected lines were not found in ${HTTP2_FILES[*]} (framework changed); the files were left as they were"
my ($root, $build_rel, $network_rel, $build_marker, $network_marker) = @ARGV;
my %markers = ($build_rel => $build_marker, $network_rel => $network_marker);
# file => list of edits; an edit is a list of [text to replace, replacement], the first found is used.
my %edits;

# --- tools/build_ps5.py: link the HTTP/2 libraries, ship nghttp2's notice ---
my $link_old = <<'PY';
    network_libs = [network_ports / "lib" / name for name in ("libcurl.a", "libssl.a", "libcrypto.a", "libz.a", "libzstd.a", "libpsl.a")] if network_ports else []
PY
my $link_new = <<'PY';
    # updates-helper: http2. libcurl with HTTP/2 and libnghttp2, built by Patch Radar's setup-toolchain.sh
    # next to this checkout (<toolchain>/http2/out), instead of the pinned libcurl.a, which has no HTTP/2.
    http2 = ROOT.parent / "http2/out"
    network_libs = [http2 / "lib/libcurl.a", http2 / "lib/libnghttp2.a",
                    *[network_ports / "lib" / name for name in ("libssl.a", "libcrypto.a", "libz.a", "libzstd.a", "libpsl.a")]] if network_ports else []
    if any(not path.is_file() for path in network_libs):
        raise RuntimeError(f"HTTP/2 libraries missing in {http2}: run Patch Radar's scripts/setup-toolchain.sh")
PY
my $notice_old = <<'PY';
    copy_notices(compatibility_client, notices / "networking")
PY
my $notice_new = $notice_old . <<'PY';
    if network_ports:  # updates-helper: http2. nghttp2 (MIT) is linked as well.
        shutil.copy2(ROOT.parent / "http2/out/nghttp2-COPYING", notices / "networking/nghttp2-LICENSE")
PY
$edits{$build_rel} = [[[$link_old, $link_new]], [[$notice_old, $notice_new]]];

# --- native/shared/network.cpp: HTTP/2 by ALPN, HTTP/1.1 where curl has no HTTP/2; downloads to disk on HTTP/1.1 ---
my $version_old = <<'CPP';
  set(CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
CPP
my $version_first = <<'CPP';
  // updates-helper: http2. HTTP/2 when the server offers it in the TLS handshake (ALPN), HTTP/1.1
  // otherwise and over plain http. No window option is set: curl grants a stream up to 10 MiB, but it
  // keeps in the heap only what a paused transfer has not taken yet, and requests answered in memory
  // never pause (an answer over maxBytes ends the transfer). Downloads to disk do pause, so they stay
  // on HTTP/1.1 (Service::configure).
  set(CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_2TLS));
CPP
my $version_new = <<'CPP';
  // updates-helper: http2 v2. HTTP/2 when the server offers it in the TLS handshake (ALPN), HTTP/1.1
  // otherwise and over plain http. A libcurl built without HTTP/2 refuses CURL_HTTP_VERSION_2TLS
  // (CURLE_UNSUPPORTED_PROTOCOL) instead of falling back, so that refusal is not counted as a failure
  // and HTTP/1.1 is asked for instead; only that second call can fail the setup. No window option is
  // set: curl grants a stream up to 10 MiB, but it keeps in the heap only what a paused transfer has
  // not taken yet, and requests answered in memory never pause (an answer over maxBytes ends the
  // transfer). Downloads to disk do pause, so they stay on HTTP/1.1 (Service::configure).
  if (curl_easy_setopt(curl, CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_2TLS)) != CURLE_OK)
    set(CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
CPP
my $files_old = <<'CPP';
  if (!configure_transport(t.curl, url, job.request.follow_redirects && job.request.headers.empty())) ok = false;
CPP
my $files_new = $files_old . <<'CPP';
  // updates-helper: http2. A download to disk pauses its transfer while no block is free. Over HTTP/2
  // curl then closes the stream's window, but what the server was already granted (up to 10 MiB a
  // stream, and 64 transfers may share one connection) still arrives and waits in the heap; over
  // HTTP/1.1 it waits in the socket. So the download service keeps HTTP/1.1, as the framework had it.
  if (files_) set(CURLOPT_HTTP_VERSION, static_cast<long>(CURL_HTTP_VERSION_1_1));
CPP
# The first version wrote the same download line: it stays as it is.
$edits{$network_rel} = [[[$version_first, $version_new], [$version_old, $version_new]],
                        [[$files_new, $files_new], [$files_old, $files_new]]];

# Each file that lacks its marker is patched; all are written or none.
my %patched;
for my $rel ($build_rel, $network_rel) {
  local $/;
  open(my $in, '<', "$root/$rel") or die "cannot read $root/$rel\n";
  my $text = <$in>;
  close $in;
  next if index($text, $markers{$rel}) >= 0;
  for my $edit (@{$edits{$rel}}) {
    my ($found) = grep { index($text, $_->[0]) >= 0 } @$edit;
    exit 3 unless $found;
    my ($old, $new) = @$found;
    my $at = index($text, $old);
    exit 3 if index($text, $old, $at + 1) >= 0;
    substr($text, $at, length $old) = $new;
  }
  $patched{"$root/$rel"} = $text;
}
for my $file (sort keys %patched) {
  open(my $out, '>', "$file.patching") or die "cannot write $file.patching\n";
  print $out $patched{$file};
  close $out or die "cannot write $file.patching\n";
}
for my $file (sort keys %patched) {
  rename("$file.patching", $file) or die "cannot replace $file\n";
}
PERL
  http2_patched || die "http2 patch: ${HTTP2_FILES[*]} in $R are still not at v2"
fi

# --- Python venv (3.12, from mise) ----------------------------------------------------
if [ ! -x "$R/.venv/bin/python3" ]; then
  PY=""
  if command -v mise >/dev/null 2>&1 && PYDIR=$(mise where python@3.12 2>/dev/null); then
    PY=$PYDIR/bin/python3
  elif command -v python3.12 >/dev/null 2>&1; then
    PY=$(command -v python3.12)
  fi
  [ -n "$PY" ] && [ -x "$PY" ] || die "Python 3.12 not found (expected from: mise where python@3.12)"
  "$PY" -m venv "$R/.venv"
fi
"$R/.venv/bin/python3" -m pip install --quiet --disable-pip-version-check -r "$R/requirements.txt" \
  || die "pip install -r requirements.txt failed in $R/.venv"

# --- node modules ---------------------------------------------------------------------
if [ ! -d "$R/node_modules" ]; then
  (cd "$R" && npm ci) || die "npm ci failed in $R"
fi

# The framework installs the bundler's packages itself (npm ci --omit=optional) only when the
# folder is missing. Repair a damaged install here: a cleanup that removed every "dist" folder
# under the checkout also removed the packages' own dist folders, and the bundle step then fails.
BRIDGE=$D/embeddedReact/bridges/quickjs/js
if [ -d "$BRIDGE/node_modules" ] && [ ! -f "$BRIDGE/node_modules/opentype.js/dist/opentype.js" ]; then
  echo "repairing $BRIDGE/node_modules"
  (cd "$BRIDGE" && npm ci --omit=optional) || die "npm ci failed in $BRIDGE"
fi

echo "toolchain ready: $R"
