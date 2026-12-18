use crate::sources::SourceRoot;
use mlua::chunk::ChunkMode;
use mlua::{Function, Lua, LuaSerdeExt, StdLib, Table};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{Manager, State};

#[derive(Default)]
pub struct Runtime(Mutex<Option<Program>>);

struct Program {
    sources: HashMap<String, String>,
    lua: Lua,
    exports: Table,
}

impl Program {
    fn load(sources: HashMap<String, String>, app: &tauri::AppHandle) -> mlua::Result<Self> {
        let libs = StdLib::TABLE
            | StdLib::STRING
            | StdLib::MATH
            | StdLib::BIT
            | StdLib::JIT
            | StdLib::PACKAGE;
        let lua = Lua::new_with(libs, Default::default())?;
        let globals = lua.globals();
        // require 只查询当前工作区的预加载模块，不走系统 Lua 搜索路径。
        let package = globals.get::<Table>("package")?;
        let loaders = package.get::<Table>("loaders")?;
        package.set(
            "loaders",
            lua.create_sequence_from([loaders.get::<Function>(1)?])?,
        )?;
        globals.set("dofile", mlua::Nil)?;
        globals.set("loadfile", mlua::Nil)?;
        for (path, source) in &sources {
            let name = if path == "/config/workbench.lua" {
                "traaauth.config".to_owned()
            } else {
                path.trim_start_matches("/lua/")
                    .trim_end_matches(".lua")
                    .replace('/', ".")
            };
            let module = lua
                .load(source)
                .set_name(format!("@{path}"))
                .set_mode(ChunkMode::Text)
                .into_function()?;
            lua.preload_module(&name, module)?;
        }
        let host = lua.create_table()?;
        let version = app.package_info().version.to_string();
        host.set(
            "version",
            lua.create_function(move |_, ()| Ok(version.clone()))?,
        )?;
        let handle = app.clone();
        host.set(
            "open_manual",
            lua.create_function(move |_, ()| Ok(crate::open_manual(handle.clone())))?,
        )?;
        let handle = app.clone();
        host.set(
            "workspace",
            lua.create_function(move |lua, ()| {
                let (entries, watching) = match handle.state::<SourceRoot>().workspace() {
                    Ok(info) => info,
                    Err(message) => return Ok(Err(message)),
                };
                let info = lua.create_table()?;
                info.set("entries", entries)?;
                info.set("watching", watching)?;
                Ok(Ok(info))
            })?,
        )?;
        let handle = app.clone();
        let read_resource = lua.create_function(move |_, path: String| {
            let root = handle.state::<SourceRoot>();
            Ok(root.read_source(&path).map(|(_, text)| text))
        })?;
        host.set("read_resource", read_resource.clone())?;
        host.set("read_source", read_resource)?;
        package.get::<Table>("loaded")?.set("traaauth", host)?;
        let exports = globals
            .get::<Function>("require")?
            .call::<Table>("workbench")?;
        Ok(Self {
            sources,
            lua,
            exports,
        })
    }

    fn call(&self, method: &str, args: &Value) -> mlua::Result<Value> {
        let function = self.exports.get::<Function>(method)?;
        let result = function.call(self.lua.to_value(args)?)?;
        self.lua.from_value(result)
    }
}

#[derive(Serialize)]
pub struct Reply {
    value: Value,
    error: Option<String>,
}

#[tauri::command(async)]
pub fn call_lua(
    app: tauri::AppHandle,
    root: State<'_, SourceRoot>,
    runtime: State<'_, Runtime>,
    method: String,
    args: Value,
) -> Result<Reply, String> {
    let mut active = runtime.0.lock().map_err(|_| "Lua 运行时不可用")?;
    // 命令只运行已生效的配置；加载新脚本时不能试运行带副作用的操作。
    if method == "execute" {
        let program = active.as_ref().ok_or("工作台命令尚未加载")?;
        let value = program.call(&method, &args).map_err(|e| e.to_string())?;
        return Ok(Reply { value, error: None });
    }
    let sources = root.lua_sources()?;
    let mut error = None;
    if active.as_ref().is_none_or(|app| app.sources != sources) {
        // 新模块的初始化和首次调用都成功后才替换当前实例。
        let candidate = Program::load(sources, &app).and_then(|app| {
            let value = app.call(&method, &args)?;
            Ok((app, value))
        });
        match candidate {
            Ok((app, value)) => {
                *active = Some(app);
                return Ok(Reply { value, error: None });
            }
            Err(reason) => error = Some(reason.to_string()),
        }
    }
    let Some(app) = active.as_ref() else {
        return Err(error.unwrap_or_else(|| "无法加载 Lua".into()));
    };
    let value = app.call(&method, &args).map_err(|e| e.to_string())?;
    Ok(Reply { value, error })
}
