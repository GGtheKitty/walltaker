import {Controller} from "@hotwired/stimulus"

export default class EmbiggenToggleController extends Controller {
    static targets = ["image"]
    static values = { thumbnail: String, original: String }

    connect()  {
        this.tick();
    }
    toggle () {
        let value = window.localStorage.getItem("embiggen-link-image")
        if (value === "false" || value === null) {
            window.localStorage.setItem("embiggen-link-image", "true")
        }
        else {
            window.localStorage.setItem("embiggen-link-image", "false")
        }
        this.tick()
    }

    tick () {
        let value = window.localStorage.getItem("embiggen-link-image")
        const expanded = value !== "false" && value !== null
        this.element.classList.toggle("embiggened", expanded)
        if (this.hasImageTarget) {
            const source = expanded ? this.originalValue : this.thumbnailValue
            if (source && this.imageTarget.getAttribute("src") !== source) {
                this.imageTarget.setAttribute("src", source)
            }
        }
    }

    imageError () {
        if (this.hasImageTarget && this.thumbnailValue && this.imageTarget.getAttribute("src") !== this.thumbnailValue) {
            this.imageTarget.setAttribute("src", this.thumbnailValue)
        }
    }
}
