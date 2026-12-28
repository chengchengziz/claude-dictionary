// 生词本电脑版的入口：node src/desktop/main.js [--hidden] [claudedict://…]
// 平时由 launch.js 在后台启动；开发时也可以直接运行（npm start）。
require('./app')
  .start({ hidden: process.argv.includes('--hidden') })
  .then((ctx) => {
    if (!ctx) process.exit(0); // 已经有一份在运行，已经让它显示窗口了
  })
  .catch((err) => {
    console.error('启动失败：', err);
    process.exit(1);
  });
