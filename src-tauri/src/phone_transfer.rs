// 仅从设置主窗口发起。两张码分别装密文和一次生成的随机解锁材料。
// 不监听网络、不经过剪贴板、日志或文件。过期时间在认证内容内，由接收端检查。
use crate::settings::{self, Provider};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde::Serialize;
use serde_json::json;

const CONTEXT: &[u8] = b"magpieclip-ai-v1";

fn seal(p: &Provider, now: i64) -> Result<(String, String), String> {
    let base = p.base_url.trim_end_matches('/');
    let url = reqwest::Url::parse(base).map_err(|_| "请检查服务网址。")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(p.form.as_str(), "responses" | "chat")
        || p.model.trim().is_empty()
        || p.api_key.trim().is_empty()
    {
        return Err("请先保存完整的 HTTPS 服务和模型。".into());
    }
    let endpoint = if p.form == "responses" {
        "responses"
    } else {
        "chat/completions"
    };
    let mut bytes = serde_json::to_vec(&json!({
        "address":format!("{base}/{endpoint}"),"model":p.model.trim(),"key":p.api_key.trim(),
        "form":p.form,"expires":now+300
    }))
    .map_err(|_| "无法准备配置。")?;
    let rng = SystemRandom::new();
    let mut secret = [0u8; 32];
    let mut nonce = [0u8; 12];
    let err = "无法生成传输码，请重试。";
    rng.fill(&mut secret).map_err(|_| err)?;
    rng.fill(&mut nonce).map_err(|_| err)?;
    let key = aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &secret).map_err(|_| err)?,
    );
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(CONTEXT),
        &mut bytes,
    )
    .map_err(|_| err)?;
    Ok((
        format!(
            "magpie-ai:1:{}",
            STANDARD.encode([nonce.as_slice(), &bytes].concat())
        ),
        format!("magpie-unlock:1:{}", STANDARD.encode(secret)),
    ))
}

fn qr(text: &str) -> Result<String, String> {
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|_| "配置太长，请在手机手动填写。")?;
    let image = code
        .render::<image::Luma<u8>>()
        .quiet_zone(true)
        .module_dimensions(6, 6)
        .build();
    let mut png = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut png, image::ImageFormat::Png)
        .map_err(|_| "无法绘制二维码。")?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png.into_inner())
    ))
}

#[derive(Serialize)]
pub struct Transfer {
    first: String,
    second: String,
}

#[tauri::command]
pub fn phone_ai_transfer(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    provider: Provider,
) -> Result<Transfer, String> {
    if window.label() != "main" {
        return Err("请在设置里操作。".into());
    }
    let prefs = settings::current(&app);
    let saved = prefs
        .providers
        .iter()
        .find(|p| {
            p.id == provider.id
                && p.form == provider.form
                && p.base_url == provider.base_url
                && p.api_key == provider.api_key
                && p.model == provider.model
        })
        .ok_or("请先保存模型设置，再生成传输码。")?;
    let (first, second) = seal(saved, chrono::Utc::now().timestamp())?;
    Ok(Transfer {
        first: qr(&first)?,
        second: qr(&second)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_codes_only_transfer_one_profile() {
        let p = Provider {
            api_key: "synthetic-only".into(),
            model: "demo".into(),
            base_url: "https://example.org/v1/".into(),
            form: "responses".into(),
            ..Default::default()
        };
        let (first, second) = seal(&p, 500).unwrap();
        assert!(!first.contains(&p.api_key) && !second.contains(&p.api_key));
        assert_ne!(first, seal(&p, 500).unwrap().0);
        for item in [&first, &second] {
            let png = qr(item).unwrap();
            let bytes = STANDARD
                .decode(png.strip_prefix("data:image/png;base64,").unwrap())
                .unwrap();
            let mut scan =
                rqrr::PreparedImage::prepare(image::load_from_memory(&bytes).unwrap().into_luma8());
            let grids = scan.detect_grids();
            assert_eq!(grids.len(), 1);
            assert_eq!(&grids[0].decode().unwrap().1, item);
        }
        let raw = STANDARD
            .decode(second.strip_prefix("magpie-unlock:1:").unwrap())
            .unwrap();
        let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &raw).unwrap());
        let mut data = STANDARD
            .decode(first.strip_prefix("magpie-ai:1:").unwrap())
            .unwrap();
        let (nonce, cipher) = data.split_at_mut(12);
        let plain = key
            .open_in_place(
                aead::Nonce::try_assume_unique_for_key(nonce).unwrap(),
                aead::Aad::from(CONTEXT),
                cipher,
            )
            .unwrap();
        let v: serde_json::Value = serde_json::from_slice(plain).unwrap();
        assert_eq!(v["address"], "https://example.org/v1/responses");
        assert_eq!(v["expires"], 800);
        assert_eq!(v["key"], p.api_key);
        assert!(v.get("id").is_none());
        assert!(seal(
            &Provider {
                base_url: "http://localhost".into(),
                ..p
            },
            0
        )
        .is_err());
    }
}
