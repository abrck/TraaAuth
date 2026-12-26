use super::*;

pub(super) fn signing_key(result: &Value) -> Result<&str, String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    result["public_key"]
        .as_str()
        .filter(|pin| pin.len() == 44 && STANDARD.decode(pin).is_ok_and(|key| key.len() == 32))
        .ok_or_else(|| "签名公钥格式无效，请核对服务器".to_owned())
}

// 仅使用已核对的公开字段，不能从管理连接推导授权地址。
fn sdk_parameters(
    address: &str,
    id: &str,
    key: &str,
    lua: bool,
    management_port: Option<u16>,
) -> Result<String, &'static str> {
    if id.len() != 36 || uuid::Uuid::try_parse(id).is_err() {
        return Err("软件 ID 无效，请刷新软件");
    }
    let url = address.trim().strip_suffix('/').unwrap_or(address.trim());
    let invalid = "请填写 HTTPS 授权域名或 http://127.0.0.1:本机授权端口";
    let (scheme, origin) = url.split_once("://").ok_or(invalid)?;
    let (host, port) = match origin.split_once(':') {
        Some((host, digits)) => {
            let port = digits
                .parse::<u16>()
                .ok()
                .filter(|&p| p != 0 && digits.bytes().all(|b| b.is_ascii_digit()))
                .ok_or("授权端口应为 1 到 65535 之间的数字")?;
            (host, port)
        }
        None if scheme == "https" => (origin, 443),
        None => return Err(invalid),
    };
    let tls = match scheme {
        "http" if host == "127.0.0.1" => {
            if management_port == Some(port) {
                return Err("请填写授权端口，不能使用当前管理端口");
            }
            ""
        }
        "https"
            if host.contains('.')
                && host.len() <= 253
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
                && !host.ends_with('.')
                && rustls::pki_types::DnsName::try_from(host).is_ok() =>
        {
            "\n    connect = assert(connect_tls),"
        }
        _ => return Err(invalid),
    };
    if lua {
        Ok(format!(
            "local sdk = require('sdk.lua.traaauth')\nlocal client = sdk.new('{id}', {{\n    host = '{host}', port = {port},\n    public_key = '{key}',{tls}\n    on_stop = assert(on_stop),\n}})"
        ))
    } else {
        Ok(format!(
            "export TRAAUTH_URL='{url}'\nexport TRAAUTH_APP_ID='{id}'\nexport TRAAUTH_PUBLIC_KEY='{key}'"
        ))
    }
}

impl Studio {
    pub(super) fn sdk_panel(&self, key: &str, cx: &mut Context<Self>) -> AnyElement {
        let mut actions = Toolbar::new("copy-sdk").small().flex_wrap();
        for (lua, label) in [(false, "复制 C11 参数"), (true, "复制 Lua 参数")] {
            actions = actions.child(Button::new(label).label(label).on_click(
                cx.listener(move |s, _, _, cx| {
                    let Some(pin) = &s.overview.public_key else { return };
                    let management_port = s.source.connection().and_then(|c| c.api.local_management_port());
                    match sdk_parameters(&s.get("auth_url", cx), &literal(&s.app["id"]), pin, lua, management_port) {
                        Ok(text) => {
                            cx.write_to_clipboard(ClipboardItem::new_string(text));
                            s.message = if lua { "已复制 Lua 接入代码，请提供 on_stop，公网还需 connect_tls 校验证书和主机名" } else { "已复制 C11 示例使用的 Bash 环境变量" }.into();
                        }
                        Err(message) => s.message = message.into(),
                    }
                    cx.notify();
                }),
            ));
        }
        GroupBox::new().title("终端接入")
            .child(v_form().small()
                .child(field().label("签名公钥").child(Label::new(key.to_owned()).selectable(true)))
                .child(field().label("授权地址").description(
                    "填写 HTTPS 授权地址，可指定端口。本机或 SSH 转发示例 http://127.0.0.1:8081"
                ).child(Input::new(&self.inputs["auth_url"]).aria_label("授权地址").small().cleanable(true))))
            .child(actions)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{sdk_parameters, signing_key};
    use serde_json::json;
    #[test]
    fn sdk_settings_keep_custom_ports() {
        let id = uuid::Uuid::nil().to_string();
        for (url, port, tls) in [
            ("http://127.0.0.1:18081", 18081, false),
            ("https://api.example.com:8443", 8443, true),
        ] {
            let lua = sdk_parameters(url, &id, "test", true, Some(18080)).expect("授权地址");
            assert!(lua.contains(&format!("port = {port},")));
            assert_eq!(lua.contains("connect = assert(connect_tls)"), tls);
            let c = sdk_parameters(url, &id, "test", false, Some(18080)).expect("授权地址");
            assert!(c.contains(&format!("TRAAUTH_URL='{url}'")));
        }
        let local = "http://127.0.0.1:18081";
        assert!(sdk_parameters(local, &id, "test", false, Some(18081)).is_err());
    }

    #[test]
    fn sdk_settings_exclude_management_fields_and_require_tls_for_domains() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let reply = json!({"public_key":STANDARD.encode([0; 32]), "token":"not-in-output"});
        let key = signing_key(&reply).expect("public key");
        assert!(signing_key(&json!({"public_key":"bad"})).is_err());
        let id = uuid::Uuid::nil().to_string();
        let c =
            sdk_parameters("http://127.0.0.1:8081", &id, key, false, Some(18080)).expect("tunnel");
        assert_eq!(c.lines().count(), 3);
        assert!(c.contains(&id) && c.contains(key) && !c.contains("not-in-output"));
        let lua =
            sdk_parameters("https://api.example.com/", &id, key, true, Some(18080)).expect("TLS");
        assert!(lua.contains("port = 443") && lua.contains("connect = assert(connect_tls)"));
        assert!(
            !sdk_parameters("http://127.0.0.1:8081", &id, key, true, Some(18080))
                .expect("local")
                .contains("connect_tls")
        );
        for value in [
            "",
            "http://127.0.0.1:18080",
            "http://127.0.0.1:0",
            "http://api.example.com:8081",
            "https://api.example.com:65536",
            "https://api.example.com:",
            "https://api.example.com:+443",
            "https://api.example.com:443/api/manage",
            "https://user@api.example.com",
            "https://api.example.com/api/manage",
            "https://api.example.com?token=abc",
            "https://api.example.com'",
        ] {
            assert!(sdk_parameters(value, &id, key, false, Some(18080)).is_err());
        }
    }
}
