FROM ubuntu:24.04@sha256:68ee22004a9109b44973313b02ff7b1de250f1de0f5ecb628d73f579aaff33ac

ARG LLVM_VERSION=21
ARG CMAKE_VERSION=3.30.5
ARG NODE_VERSION=24.3.0
ARG RUSTUP_VERSION=1.29.1
ARG RUST_TOOLCHAIN=nightly-2026-07-20

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget git gnupg lsb-release software-properties-common unzip xz-utils \
      python3 ruby perl make ninja-build pkg-config libtool automake autoconf golang \
      libicu-dev nasm bison gawk file \
    && wget -qO /tmp/llvm.sh https://apt.llvm.org/llvm.sh \
    && bash /tmp/llvm.sh "${LLVM_VERSION}" \
    && rm -rf /tmp/llvm.sh /var/lib/apt/lists/*

RUN case "$(uname -m)" in \
      x86_64) sum=83de8839f3fb0d9caf982a0435da3fa8c4fbe2c817dfec99def310dc7e6a8404 ;; \
      aarch64) sum=93c3b8920379585dece1314f113c6c9008eaedfe56023c78d856fc86dad5b8e2 ;; \
    esac \
    && curl -fsSL -o /tmp/cmake.sh "https://github.com/Kitware/CMake/releases/download/v${CMAKE_VERSION}/cmake-${CMAKE_VERSION}-linux-$(uname -m).sh" \
    && echo "${sum}  /tmp/cmake.sh" | sha256sum -c - \
    && sh /tmp/cmake.sh --skip-license --prefix=/usr/local && rm /tmp/cmake.sh

RUN case "$(uname -m)" in \
      x86_64) arch=x64 sum=bbeb5fb8113b44fc30f5a5887dbc0ab66af8e56139f5f9fbe7c7a1aa056246dc ;; \
      aarch64) arch=arm64 sum=371fc060d5dd4de565586c3cc70034956db67a8f3dae0f0e5724fa56147c472a ;; \
    esac \
    && curl -fsSL -o /tmp/node.tar.gz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${arch}.tar.gz" \
    && echo "${sum}  /tmp/node.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 && rm /tmp/node.tar.gz

RUN case "$(uname -m)" in \
      x86_64) asset=bun-linux-x64-baseline sum=c678040f14fe0440eb839d37cbd0ce4c051a32da72806ac97de6a6aab6bf728f ;; \
      aarch64) asset=bun-linux-aarch64 sum=54328bbc2d9c8e0c9f892c544d66c57a83b84139e34909e5ee81758f1ac8fda7 ;; \
    esac \
    && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/${asset}.zip" \
    && echo "${sum}  /tmp/bun.zip" | sha256sum -c - \
    && unzip -q /tmp/bun.zip -d /tmp/bun && mv /tmp/bun/*/bun /usr/local/bin/bun && rm -rf /tmp/bun /tmp/bun.zip

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:/usr/lib/llvm-${LLVM_VERSION}/bin:$PATH
RUN case "$(uname -m)" in \
      x86_64) sum=dda7234360b7f578ca8b0ddcb80145646fa61a67c1720a5abc7051b35c9fcb71 ;; \
      aarch64) sum=15f6e4ce9f583b929c996c91562bad6d4454f3281de858b02cdfdef615fac433 ;; \
    esac \
    && curl -fsSL -o /tmp/rustup-init "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/$(uname -m)-unknown-linux-gnu/rustup-init" \
    && echo "${sum}  /tmp/rustup-init" | sha256sum -c - \
    && chmod +x /tmp/rustup-init \
    && /tmp/rustup-init -y --profile minimal --default-toolchain "${RUST_TOOLCHAIN}" \
    && rm /tmp/rustup-init \
    && rustup component add rust-src --toolchain "${RUST_TOOLCHAIN}"

WORKDIR /work/bun
