{
  flake-utils,
  nixpkgs,
  ...
}:
let
  systems = [
    "aarch64-darwin"
    "x86_64-darwin"
    "aarch64-linux"
    "x86_64-linux"
  ];
in
flake-utils.lib.eachSystem systems (
  system:
  let
    pkgs = import nixpkgs { inherit system; };
    version = "0.180.0";
    platform =
      {
        aarch64-darwin = {
          npm = "darwin-arm64";
          hash = "sha256-0aztoTINXvlb5VnZd0Xl08kDSYk3fwhA76O9azxcDpQ=";
        };
        x86_64-darwin = {
          npm = "darwin-x64";
          hash = "sha256-0C/tXs49zlLfMDRAR03Bp0cyelx+SQVB7ROlZSkC2qc=";
        };
        aarch64-linux = {
          npm = "linux-arm64";
          hash = "sha256-wCOwCRpOy9MA89zN2jjGWzJRSVaa/Tsjh4oVHuY3LBI=";
        };
        x86_64-linux = {
          npm = "linux-x64";
          hash = "sha256-I3zkcwZlklxNSdhw2vOiZgWiT9xgmHq8k5xHCFq0RXE=";
        };
      }
      .${system};
    src = pkgs.fetchurl {
      url = "https://registry.npmjs.org/@openai/codex/-/codex-${version}-${platform.npm}.tgz";
      hash = platform.hash;
    };
  in
  {
    packages.codex =
      pkgs.runCommand "codex-${version}"
        {
          pname = "codex";
          inherit src version;
        }
        ''
          tar -xzf "$src"
          # Keep the package metadata and bundled resources beside bin for discovery.
          mkdir -p "$out"
          cp -R package/vendor/*/. "$out/"
        '';
  }
)
