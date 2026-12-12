# Noise 跨语言互通实验

这个目录只用于研究，不参与 TokenFly 的实际连接。Android 测试代码和依赖只放在 `androidTest` 中，Node 测试进程只监听本机端口。两端的固定私钥是公开测试数据，绝不能用于真实设备或生产环境。

实验使用 `Noise_XX_25519_ChaChaPoly_BLAKE2b`，由 Android 模拟器上的 `org.signal.forks:noise-java:0.1.1` 与 Node.js 上的 `noise-protocol:3.0.2` 互通。它测试以下行为：

- 双方校验预先给定的对端公钥后交换加密消息。
- Android 拒绝不匹配的工作设备公钥，且不会发送第三条握手消息。
- Node 端拒绝不匹配的手机公钥和被修改的密文。
- 同一连接中，先确认第一条密文已被接受，再重发同一密文并验证对方断开连接。

这些测试只证明实验中选定的 BLAKE2b 套件和固定测试数据能够互通，并不验证产品的完整配对、安全性或所有 Android 版本。产品连接另行实现了 `Noise_XX_25519_ChaChaPoly_SHA256`、设备身份、二维码配对和撤销，相关边界见 [安全与数据](../../docs/security.md)。实验使用的 Node 包标注为 Beta，且读取了其内部状态 `state.rs` 来检查对端公钥；这些实现细节不应直接作为产品接口或独立安全审查的替代。

## 运行

需要 Node.js、Android SDK、已启动的 Android 模拟器，以及一个已构建的 Android debug 包。在仓库根目录分别执行：

```sh
npm ci --prefix experiments/noise-interop --ignore-scripts
node experiments/noise-interop/server.cjs
```

保持该测试进程运行，在另一个终端执行：

```sh
cd android
./gradlew assembleDebug assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w \
  -e class com.tokenfly.app.NoiseInteropTest \
  com.tokenfly.app.test/androidx.test.runner.AndroidJUnitRunner
```

测试使用 Android 模拟器的 `10.0.2.2` 连接本机的 `127.0.0.1:18789`。`npm ci --ignore-scripts` 依赖目标平台有可用的 sodium 预构建二进制；如需在其他平台编译本机依赖，应先核验相关安装脚本和依赖来源。

## 依赖核验记录

另一个候选包 `noise-handshake@4.2.0` 没有加入项目。它的 [cipher.js](https://unpkg.com/noise-handshake@4.2.0/cipher.js) 在 nonce 中仅写入 32 位计数且未在该处拒绝溢出；如果将其直接用于长期传输、又没有外部强制换钥，在同一密钥下达到 2³² 条消息后会重用 nonce。[Noise 规范](https://noiseprotocol.org/noise.html#the-cipherstate-object)定义了更宽的计数器和溢出处理。该结论针对候选包的传输密文状态，不代表握手消息本身会达到这一数量。
