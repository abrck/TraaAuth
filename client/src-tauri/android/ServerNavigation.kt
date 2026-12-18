package io.github.abrck.traaauth

import android.app.AlertDialog
import android.net.Uri
import android.os.Build
import android.text.InputType
import android.view.View
import android.webkit.HttpAuthHandler
import android.webkit.WebView
import android.widget.EditText
import android.widget.LinearLayout
import androidx.activity.addCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type

internal class ServerNavigation(private val view: WebView) {
    private val activity = view.context as WryActivity

    init {
        val content = activity.findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { frame, insets ->
            val safe = insets.getInsets(Type.systemBars() or Type.displayCutout() or Type.ime())
            frame.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)

        val dispatcher = activity.onBackPressedDispatcher
        dispatcher.addCallback(activity) {
            if (view.canGoBack()) {
                view.goBack()
            } else {
                isEnabled = false
                dispatcher.onBackPressed()
                isEnabled = true
            }
        }
    }

    // 只接收从本机到管理站、从管理站到该站软件的顶层登录请求。
    private fun accepts(entry: Uri, host: String): Boolean {
        if (entry.scheme != "https" || entry.host != host || entry.userInfo != null ||
            entry.path != "/" || entry.query != null) return false
        val from = view.copyBackForwardList().currentItem?.url?.let(Uri::parse) ?: return false
        if (entry.fragment == "mobile") return from.host == "tauri.localhost" && from.port == -1
        return entry.fragment == "from-launcher" && from.scheme == "https" &&
            from.fragment == "mobile" && from.port == entry.port &&
            host.substringAfter('.') == from.host && softwareId.matches(host.substringBefore('.'))
    }

    fun authenticate(entry: Uri?, handler: HttpAuthHandler, host: String, realm: String) {
        if (entry == null || realm != "TraaAuth" || !accepts(entry, host)) {
            handler.cancel()
            return
        }
        val account = EditText(activity).apply {
            hint = "账号"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        val password = EditText(activity).apply {
            hint = "密码"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSaveEnabled = false
        }
        val form = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            val inset = (24 * resources.displayMetrics.density).toInt()
            setPadding(inset, 0, inset, 0)
            if (Build.VERSION.SDK_INT >= 26) importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            addView(account)
            addView(password)
        }
        fun cancel() {
            view.stopLoading()
            handler.cancel()
        }
        AlertDialog.Builder(activity)
            .setTitle(if (handler.useHttpAuthUsernamePassword()) "登录服务器" else "账号或密码错误")
            .setMessage("https://" + entry.authority)
            .setView(form)
            .setNegativeButton("取消") { _, _ -> cancel() }
            .setOnCancelListener { cancel() }
            .setPositiveButton("登录") { _, _ ->
                handler.proceed(account.text.toString(), password.text.toString())
                password.text.clear()
            }
            .show()
    }

    private companion object {
        val softwareId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")
    }
}
