# MagpieClip NAS 存储与同步

## 选择连接方式

- 只用本地文件夹即可在 Windows 或 macOS 上摘录、阅读、搜索、管理课题、查看研究动态和记录假设与实验。模型由桌面端配置。使用在线模型或联网检索仍需能连接对应服务。
- 希望断开 NAS 后继续编辑，建议每台电脑保留本地库，选择「本地优先」并开启双向同步。已有 WebDAV 的用户可以继续读写原文件夹，密码仅供本次运行。
- 需要设备配对、独立撤销访问权限和自动重连时，可以部署本服务。默认由桌面端归类、建立索引、生成 Wiki 和调用模型。NAS 保存文件、核验版本，按需提供变更清单和原文检索。桌面关闭后仍可访问共享文件，研究整理等到桌面运行时进行。请为服务单独准备一个目录，不要让两个服务同时管理它。

首次配对只选择保存位置。**如果本地和 NAS 已有不同资料，先备份两端并关闭定时同步。** 选择「仅 NAS」不会自动上传本地笔记，断开 NAS 后可用的离线副本只供阅读。选择双位置时，首选位置保存失败会尝试另一处并提示实际位置。

双向同步会复制摘录和图片。开启研究同步后，两端也会交换课题规则、研究动态、假设和实验记录。索引和 Wiki 由桌面根据各位置的资料生成。未同步到本机的文件在 NAS 离线时无法读取。同步无法替代备份，尤其是各位置独立保留的原始快照与文档历史。

## 在支持 Docker 的 NAS 上初始化

先确认有 Docker Compose、OpenSSL 1.1.1 或更新版本和能够运行 Node 22 镜像的处理器。选定固定的局域网 IPv4 地址和空闲端口。以下示例用普通账号准备文件，容器以该账号的数字身份运行。将仓库放在 ~/MagpieClip/app，数据留在仓库外。只把服务部署到自己管理的可信设备。

~~~sh
cd ~/MagpieClip
umask 077
# 改为 NAS 实际局域网地址
LAN_IP=192.168.1.20
PORT_TCP=17643
PORT_TCP="$PORT_TCP" sh app/server/init.sh data "$LAN_IP"
printf 'NAS_UID=%s\nNAS_GID=%s\nDATA_DIR=%s/data\nLAN_IP=%s\nPORT_TCP=%s\n' \
  "$(id -u)" "$(id -g)" "$PWD" "$LAN_IP" "$PORT_TCP" > deploy.env
mc() { sudo docker compose --env-file "$HOME/MagpieClip/deploy.env" -p magpieclip -f "$HOME/MagpieClip/app/server/compose.yml" "$@"; }
mc up -d
mc ps
curl --cacert data/private/ca.crt "https://$LAN_IP:$PORT_TCP/health"
~~~

容器只需仓库中的 package.json、src 和 server，挂载为只读。支持单独拷贝这些目录。服务依赖系统内置的 Node 模块。只有终端显示配对二维码才需要在 app 目录运行 `npm ci --prefix server --ignore-scripts`。容器按 unless-stopped 策略重启，健康检查访问库证书对应的 HTTPS 服务。请限制在可信局域网或自管的安全远程网络，不要将服务端口公开到互联网。

## 用账号和密码登录

**已配对的电脑不用重新登录。** 登录使用 MagpieClip 自己的账号 ID 和密码。请勿输入绿联云、SSH 或 NAS 系统密码。

1. 在已配对的电脑打开「设置 → 存储与同步 → 我的账号与设备 → 设置密码」。密码长度为 10 到 128 个字符。库主的账号 ID 是 `owner`，首次设密只能在已授权的管理设备上操作。普通用户可在自己的读写设备上设置。尚未有任何已配对设备时，请先用下方的一次性配对码加入。
2. 在另一台电脑的「存储与同步」里选择包含 NAS 的保存顺序和「MagpieClip 知识服务 → 账号密码登录」。允许系统访问本地网络，选择自动发现的服务。找不到时可输入局域网 IPv4 地址，再点「按 IP 查找」。
3. 展开原电脑「存储与同步」里的「服务器指纹」，逐组核对新电脑显示的指纹。不同或无法确认时请勿输入密码。核对后填写账号 ID、设备名称和密码，点「登录并保存」。新设备获得普通读写权限，原账号的共享库权限不变，管理权不会自动转移。
4. 登录默认进入个人库。想离线工作，两端都选「本地优先」，设置同步间隔，开启变化时自动同步和研究数据同步。密码登录使用独立的本地文件夹，不会自动把原先纯本地目录上传。已有配对的设备继续使用原来路径。

在「我的账号与设备」可修改密码、查看设备和撤销普通设备。改密不会注销已有设备，设备丢失时请单独撤销。撤销设备无法阻止知道密码的人重新登录。退出登录会注销当前普通设备并切回独立的本地目录，不删除已下载资料。请先同步并记下原路径。账号密码登录后，再用同一账号和同一 NAS 地址、证书登录可继续使用上次密码登录的目录。管理设备需先在 NAS 上移除管理权才能退出。

### 局域网发现与升级

升级时保留整个 data 目录与 deploy.env，更新代码并按上节执行 `mc up -d --force-recreate`。Compose 额外启动 discovery 容器，使用宿主网络，只读取公开地址和 CA 证书。发现使用 UDP 17644，按 IP 查找也使用该端口。仅响应 NAS 所在 IPv4 子网的请求。请将访问限制在可信局域网，不要把端口转发到公网。跨子网、访客网络、禁用广播或系统未授予本地网络权限时可能无法发现。原配对与 HTTPS 同步不依赖发现进程。

## 配对和撤销

使用上一节定义的 mc 函数，执行下列命令。无 Docker 管理权限但有数据目录权限时，也可在 NAS 的 ~/MagpieClip 下通过 `MAGPIE_DATA="$PWD/data" node app/server/admin.mjs pair Windows` 生成配对码，需要 Node 18.20 以上。

~~~sh
mc exec -T magpieclip node server/admin.mjs pair Windows
mc exec -T magpieclip node server/admin.mjs pair Mac --qr
mc exec -T magpieclip node server/admin.mjs devices
mc exec -T magpieclip node server/admin.mjs revoke DEVICE_ID
~~~

1. 在 Windows 或 macOS 打开「设置 → 存储与同步」，选择包含 NAS 的保存顺序。
2. 连接方式选「MagpieClip 知识服务 → 使用配对码」，粘贴整段配对码。库主的码以 mc1. 开头，其他用户的码以 mc2. 开头。核对地址再点「验证并保存」。不需要填写 NAS 的 SSH 密码。
3. 服务为每台设备生成独立凭据。桌面把信任根和令牌放入 Windows 凭据管理器或 macOS 钥匙串。一次性配对码含临时授权与本库公开证书，5 分钟失效，重新生成会替换同一用户上一张未用的码。仅私下交给目标用户，不要写入日志或提交到 Git。
4. 丢失设备时在服务端撤销对应 ID。撤销阻止后续请求，无法远程删除设备已保存的数据。需要换设备时生成新码。

默认设备可以读写该用户有权访问的全部库。为检索工具加 `--readonly`，只允许检索、读取和查看任务。加 `--append` 可以读取和追加新笔记，不能覆盖文件、修改任务或发起研究。不要给外部工具分发桌面写入凭据。

## 多人使用一台 NAS

### 在软件中管理

在已授权的 Windows 或 Mac 上打开「设置 → 存储与同步 → 用户与共享库」。这些操作直接在 NAS 生效，无需另存存储设置。普通设备只显示自己可以使用的库。

1. 在「用户与设备」点「新增用户」，填写显示名称和唯一用户 ID。每个人都有独立的个人库。
2. 选中该用户，点「生成配对码」，输入设备名称并选择权限。复制后私下交给本人，5 分钟内仅能使用一次。为另一台设备配对时要重新生成，之前尚未使用的码会失效，已配对设备不受影响。**给他人配对前核对选中的是对方的账号。** 管理设备可以为任一用户签发配对码，请妥善保管。
3. 到「共享库」点「新建共享库」，或选择已有库改名。新库默认无人可访问。逐人选择「无权访问」「只读」或「可编辑」，想自己使用也要给库主授权。成员在「存储与同步」点「刷新列表」即可选库。
4. 共享库权限与设备权限同时生效。只读成员用读写设备也不能修改共享库。仅追加设备能读、能新增摘录，不能修改或删除已有资料。只读访问建议选「仅 NAS」，避免双向同步尝试上传。
5. 移除某人的共享库权限，不影响个人库或其他库。设备丢失时，从该用户名下找到设备，点「撤销访问」。撤权无法远程清除已下载资料。

### 首次指定管理设备

日常管理不需要登录 NAS。首次启用或更换管理设备时，由 NAS 管理员核对设备编号并单独授权。只有库主的读写设备可以获得管理权。升级、生成新配对码、加入共享库都不会自动提权。管理设备只能在 NAS 端撤销。

~~~sh
cd ~/MagpieClip
export MAGPIE_DATA="$PWD/data"
node app/server/admin.mjs devices
node app/server/admin.mjs grant-admin DEVICE_ID
# 只收回管理权，保留库主的普通访问权限
# node app/server/admin.mjs remove-admin DEVICE_ID
~~~

授权后在「存储与同步」刷新列表。如果未显示管理入口，请确认连接的是新版 MagpieClip 知识服务，并核对设备列表中对应行是否带有 admin 标记。普通 WebDAV 仍由其服务端管理权限。

### 命令行管理与旧设备

旧资料和原配对设备都归库主 `owner`，升级不移动文件。先用 `devices` 核对旧设备。若以前给别人配过设备，先撤销对应设备，再按下列步骤为对方单独配对。**不带 --user 的配对码可读写库主的个人库，不能给其他人使用。**

以下命令由管理员在 NAS 上运行。示例中 alice 是新用户，库主和 alice 都能编辑「课题协作」。只需要个人库时，跳过创建共享库和授权的三行。不要重复创建已有的用户或库。

~~~sh
cd ~/MagpieClip
export MAGPIE_DATA="$PWD/data"
admin() { node app/server/admin.mjs "$@"; }
admin add-user alice "小明"
team=$(admin add-library "课题协作")
admin grant "$team" owner
admin grant "$team" alice
admin pair "小明的 Mac" --user alice
~~~

- 把最后一行生成的整段码私下交给小明。每台设备单独生成一次，用同一个用户 ID 即可访问同一个个人库。共享库的成员可查看库内资料、图片、研究记录和历史。用 `admin grant "$team" alice --readonly` 限制为只读，不加该选项即授予读写权限。
- 配对后默认进入个人库。两端到「设置 → 存储与同步」点「刷新列表」，在「使用的库」选同一个共享库并「验证并保存」。选本地优先，设置同步间隔并开启「有变化时自动同步」和「同步研究数据」。**只有当前库自动同步**。切换前请保存摘录并等同步完成，旧窗口仍写入原库。切换本身不会复制私人资料。
- 新用户个人库和每个共享库会使用独立本地目录，重新配对后会分配新目录。先检查是否还有未上传的离线修改。多个人共用电脑时请用各自的系统账号。NAS 的文件管理员和系统管理员仍能读取磁盘内容，避免直接共享服务数据目录。
- 用 `admin users`、`admin libraries`、`admin devices` 查看用户、库编号及成员、设备归属。用 `admin remove "$team" alice` 取消单个库的访问，重新登录终端后先从列表取得库编号。用 `admin revoke-user alice` 注销该用户所有设备及未兑换的配对码，保留用户、资料和成员关系。撤权对后续请求生效，已下载的本地文件仍会保留。
- 停服备份整个 data，包含原 library、private 和新增 spaces。单库导入导出在原命令后加 `--user alice` 或 `--library "$team"`。命令行客户端用 `node server/client.mjs libraries 凭据文件` 列出可用库，其他操作可加 `--library 库编号`。普通 WebDAV 的权限仍由 WebDAV 服务管理。

## 存储模式与旧版兼容

Compose 和直接运行 `node server/admin.mjs serve` 都默认启用纯存储模式（`MAGPIE_STORAGE_ONLY=1`）。服务不读取旧模型配置，不启动定时分析或自动写入研究文件。桌面通过带版本条件的请求新建和修改规则、动态、索引及 Wiki。原文快照和文档历史只允许新建。共享库内的数据仍能被有相应权限的设备读取，请保护配对码和 NAS 账号。

使用有权限的设备查询 `GET /v1/tasks`，返回的 `storageOnly` 为 `true` 即表示纯存储。此时 `PROPFIND` 响应头含 `X-Magpie-Storage-Only: 1`，`POST /v1/analyze` 对有效版本返回 204，不产生任务。增量目录在请求 `GET /v1/changes?after=版本号` 时刷新。切换模式后从 `after=-1` 重新获取目录。

升级时先更新各台桌面客户端，旧客户端可能仍等待 NAS 生成研究结果。保留原来的数据目录和设备配对，替换服务代码并执行 `mc up -d --force-recreate`。切换不会清空已有研究文件、旧任务和模型配置。确需恢复旧版服务端整理时，在 `deploy.env` 中设置 `MAGPIE_STORAGE_ONLY=0` 并重建容器。恢复前请检查旧队列、预算和模型授权，待处理任务可能继续执行。

### 设备怎样发现更新

启用自动同步后，已配对的桌面客户端每 5 秒查询一次 `GET /v1/sync-revision`。请求使用现有设备凭据，返回 `{"revision":"…"}`。服务只读内存中的变化标记，无需扫描知识库。客户端只比较标记是否相同，发现变化后再按文件版本同步。两台电脑写入同一篇摘录时仍需核对冲突。

纯存储和旧版研究模式都支持此接口。服务启动时生成新标记。通过服务新增、编辑或删除摘录，写入附件、课题规则或研究动态，创建或移动可见文件夹时，标记都会改变。重试同一写入、更新索引、Wiki、原始快照或历史版本不会反复触发同步。标记与 `/v1/changes` 的目录序号相互独立。

直接从文件管理器修改 NAS 上的文件不会即时更新标记。定时同步会重新核对目录，急需更新时可点「立即同步」。服务升级后无需重新配对。

### 仅限旧模式的研究任务

- 不配置模型也可以更新课题、原文快照、索引和 Wiki。服务在写入后调度，约每 30 秒检查外部文件变动。桌面刷新时读取共享结果。暂停会阻止下一批工作，已发出的请求应另行取消。
- 如需服务端推断，由管理员在 data/private/model.json 手动配置专用的 HTTPS Chat Completions 服务。文件仅应允许服务账号访问。可用字段为 enabled（默认关闭）、endpoint（完整请求地址）、model、key、dailyRequests（每日最多请求次数，按 UTC 日期计算）和 allowReferences（默认关闭）。不配置正整数预算就不会发出请求。不要使用或复制桌面设置文件作为模型配置。
- 只有用户开启自动研究且本次没有跳过时，客户端才请求服务分析这一版本。先整理正文时等待整理结束再提交。默认只用本篇正文，管理员单独开启 allowReferences 后才可使用同库候选。跨课题还需要桌面允许。合计最多 5 段，每段最多 1,500 个字符。用户手动选择的桌面 AI 功能仍使用本机模型。联网订阅在桌面运行。
- 超时或重启时如果模型是否已经收费未知，任务保留为待核对。核对记录后再决定是否重试。失败或过期结果不会改写原文。关闭服务端模型不会撤回已发出的请求。

## 备份、迁移和退出

停服后对整个 data 目录做受控备份。private 含证书私钥、已授权设备的令牌摘要、操作收据、任务与可选的模型密钥，应单独加密保管。普通资料导出只复制 library 内的 Markdown、研究文件和图片，不导出服务凭据。

~~~sh
cd ~/MagpieClip
mc stop
export MAGPIE_DATA="$PWD/data"
node app/server/admin.mjs export "$HOME/magpie-backup"
node app/server/admin.mjs export "$HOME/magpie-backup" --apply
mc start
~~~

先不带 --apply 预览资料、课题、手动归类、假设、附件、目标占用和冲突。预览含私人信息。确认后再写入新目录。恢复时先在**另一个全新数据目录**运行 init.sh，启动服务前切换 MAGPIE_DATA 到新目录，再执行同样的两条命令，把 export 换成 import 并指定备份目录。核对导出摘要、资料和附件，确认无误再切换。完整恢复服务身份需要恢复原 private 备份。外部目录含符号链接、未支持的文件、超限内容或缺失托管图片时会阻止导入。

退出服务模式可以将导出的资料作为本地库打开。旧资料中的路径引用可能带原存储位置，切换位置后应复核图文链接和旧资料身份。升级时保留数据目录，替换只读代码，运行 `mc up -d --force-recreate` 并检查健康状态。证书绑定主机地址，有效期 730 天。更换地址或证书前先备份，使用新目录初始化证书并重新配对，不能忽略证书错误。

## 命令行和 MCP

命令行适合使用专用设备授权的本机脚本。凭据文件是私密文件，放在仓库和同步目录之外，在 Windows 上选择只有当前用户可读的目录。以下示例在 NAS 本机使用只读授权，普通账号需要能访问数据目录。

~~~sh
cd ~/MagpieClip/app
umask 077
MAGPIE_DATA="$HOME/MagpieClip/data" node server/admin.mjs pair tools --readonly | node server/client.mjs pair "$HOME/.magpie-reader"
node server/client.mjs search "$HOME/.magpie-reader" "协作"
node server/client.mjs read "$HOME/.magpie-reader" "example.md"
node server/client.mjs mcp "$HOME/.magpie-reader"
~~~

MCP 采用 stdio，提供 search_notes 和 read_note，返回相对路径、版本及原文或片段。主机配置中使用 node 和脚本、凭据文件的绝对路径。工具不提供联网或改写能力。授权写入的 CLI 还支持 append 和 edit，依次传入凭据文件、共享库相对路径和本机 Markdown 文件。终端显示内容后必须手动输入 YES 确认。服务端保留最近 1,000 条写操作的时间、设备、方法和路径摘要。
