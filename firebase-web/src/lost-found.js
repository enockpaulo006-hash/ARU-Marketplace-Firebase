
import "./lost-found.css";

import { onAuthStateChanged } from "firebase/auth";
import { auth, db } from "./firebase.js";

import {
    addDoc,
    collection,
    getDocs,
    serverTimestamp
} from "firebase/firestore";

// Cloudinary settings currently used by ARU Marketplace
const CLOUDINARY_CLOUD_NAME = "didth7hcw";
const CLOUDINARY_UPLOAD_PRESET = "aru_marketplace_products";

const CLOUDINARY_UPLOAD_URL =
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

const MAX_SOURCE_FILE_SIZE = 5 * 1024 * 1024;
const MAX_OUTPUT_FILE_SIZE = 500 * 1024;
const MAX_IMAGE_DIMENSION = 1600;

// HTML elements
const formPanel = document.getElementById("lf-form-panel");
const toggleFormButton = document.getElementById("lf-toggle-form");
const closeFormButton = document.getElementById("lf-close-form");

const reportForm = document.getElementById("lf-report-form");
const authNotice = document.getElementById("lf-auth-notice");

const submitButton = document.getElementById("lf-submit-button");
const formMessage = document.getElementById("lf-form-message");

const imageInput = document.getElementById("lf-image");
const imagePreview = document.getElementById("lf-image-preview");
const previewImage = document.getElementById("lf-preview-image");

const publicGrid = document.getElementById("lf-public-grid");
const publicMessage = document.getElementById("lf-public-message");
const refreshButton = document.getElementById("lf-refresh");

let currentUser = null;
let selectedImage = null;
let isSubmitting = false;

// --------------------------------------------------
// SHOW AND HIDE REPORT FORM
// --------------------------------------------------

toggleFormButton.addEventListener("click", () => {
    formPanel.hidden = !formPanel.hidden;

    if (!formPanel.hidden) {
        formPanel.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    }
});

closeFormButton.addEventListener("click", () => {
    formPanel.hidden = true;
});

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

onAuthStateChanged(auth, (user) => {
    currentUser = user;

    // Visitors can browse, but only signed-in users can report.
    authNotice.hidden = Boolean(user);
    reportForm.hidden = !user;
});

// --------------------------------------------------
// IMAGE SELECTION AND PREVIEW
// --------------------------------------------------

imageInput.addEventListener("change", async () => {
    const file = imageInput.files?.[0];

    selectedImage = null;
    imagePreview.hidden = true;

    if (!file) return;

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(file.type)) {
        showFormMessage(
            "Choose a JPG, PNG or WEBP image.",
            "error"
        );

        imageInput.value = "";
        return;
    }

    if (file.size > MAX_SOURCE_FILE_SIZE) {
        showFormMessage(
            "The selected image is larger than 5 MB.",
            "error"
        );

        imageInput.value = "";
        return;
    }

    try {
        selectedImage = await optimizeImage(file);

        previewImage.src = URL.createObjectURL(selectedImage);
        imagePreview.hidden = false;

        showFormMessage("", "");

    } catch (error) {
        console.error("Image processing failed:", error);

        showFormMessage(
            "Could not process this image. Please choose another one.",
            "error"
        );

        imageInput.value = "";
    }
});

// --------------------------------------------------
// REFRESH PUBLIC ITEMS
// --------------------------------------------------

refreshButton.addEventListener("click", loadPublicItems);

// --------------------------------------------------
// SUBMIT LOST OR FOUND REPORT
// --------------------------------------------------

reportForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!currentUser) {
        showFormMessage(
            "Please log in before submitting a report.",
            "error"
        );

        authNotice.hidden = false;
        return;
    }

    if (isSubmitting) return;

    const itemType =
        document.getElementById("lf-item-type").value;

    const itemDate =
        document.getElementById("lf-item-date").value;

    const description =
        document.getElementById("lf-description").value.trim();

    const location =
        document.getElementById("lf-location").value.trim();

    const reporterPhone =
        document.getElementById("lf-phone").value.trim();

    if (!selectedImage) {
        showFormMessage(
            "Please select a clear photo of the item.",
            "error"
        );
        return;
    }

    if (!/^0[67]\d{8}$/.test(reporterPhone)) {
        showFormMessage(
            "Enter a valid 10-digit Tanzanian mobile number starting with 06 or 07.",
            "error"
        );
        return;
    }

    if (
        !itemType ||
        !itemDate ||
        description.length < 5 ||
        location.length < 2
    ) {
        showFormMessage(
            "Please complete all required fields.",
            "error"
        );
        return;
    }

    isSubmitting = true;
    submitButton.disabled = true;

    submitButton.innerHTML = `
        <span class="spinner-border spinner-border-sm"
              aria-hidden="true"></span>
        Uploading and submitting...
    `;

    try {
        // Upload image to Cloudinary
        const uploadedImage =
            await uploadToCloudinary(selectedImage);

        // Save report privately as pending.
        // Moderator approval is required before public display.
        await addDoc(collection(db, "lostFoundReports"), {
            itemType,
            itemDate,
            description,
            location,
            reporterPhone,

            reporterId: currentUser.uid,

            imageUrl: uploadedImage.url,
            cloudinaryPublicId: uploadedImage.publicId,

            status: "pending",
            createdAt: serverTimestamp()
        });

        reportForm.reset();

        selectedImage = null;

        imagePreview.hidden = true;
        previewImage.removeAttribute("src");

        showFormMessage(
            "Your report has been submitted. It will appear publicly only after moderator approval.",
            "success"
        );

    } catch (error) {
        console.error("Report submission failed:", error);

        if (error.code === "permission-denied") {
            showFormMessage(
                "Your report could not be saved. Firestore rules may need updating.",
                "error"
            );
        } else {
            showFormMessage(
                error.message || "Submission failed. Please try again.",
                "error"
            );
        }

    } finally {
        isSubmitting = false;
        submitButton.disabled = false;

        submitButton.innerHTML = `
            <i class="bi bi-send"></i>
            Submit for moderator review
        `;
    }
});

// --------------------------------------------------
// LOAD PUBLIC APPROVED ITEM PHOTOS
// --------------------------------------------------

async function loadPublicItems() {
    publicGrid.replaceChildren();

    publicMessage.textContent =
        "Loading approved item photos...";

    refreshButton.disabled = true;

    try {
        const snapshot = await getDocs(
            collection(db, "lostFoundPublic")
        );

        const items = snapshot.docs.map((entry) => ({
            id: entry.id,
            ...entry.data()
        }));

        items.sort((a, b) => {
            const aTime = a.approvedAt?.toMillis?.() || 0;
            const bTime = b.approvedAt?.toMillis?.() || 0;

            return bTime - aTime;
        });

        if (items.length === 0) {
            publicMessage.textContent =
                "There are no approved item photos yet.";

            return;
        }

        publicMessage.textContent = "";

        items.forEach((item) => {
            if (
                typeof item.imageUrl !== "string" ||
                !item.imageUrl.startsWith(
                    "https://res.cloudinary.com/"
                )
            ) {
                return;
            }

            const card = document.createElement("article");
            card.className = "lf-photo-card";

            const image = document.createElement("img");

            image.src = item.imageUrl;
            image.alt = "Approved lost or found item";
            image.loading = "lazy";

            image.addEventListener("error", () => {
                card.remove();
            });

            card.appendChild(image);
            publicGrid.appendChild(card);
        });

        if (publicGrid.children.length === 0) {
            publicMessage.textContent =
                "No displayable approved item photos were found.";
        }

    } catch (error) {
        console.error(
            "Could not load public Lost & Found items:",
            error
        );

        if (error.code === "permission-denied") {
            publicMessage.textContent =
                "Public listing is not available yet. Please update the Firestore rules first.";
        } else {
            publicMessage.textContent =
                "Could not load approved item photos. Please try again.";
        }

    } finally {
        refreshButton.disabled = false;
    }
}

// --------------------------------------------------
// CLOUDINARY IMAGE UPLOAD
// --------------------------------------------------

async function uploadToCloudinary(file) {
    const body = new FormData();

    body.append("file", file);
    body.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);

    const response = await fetch(CLOUDINARY_UPLOAD_URL, {
        method: "POST",
        body
    });

    const result = await response.json();

    if (!response.ok) {
        throw new Error(
            result.error?.message ||
            "Cloudinary image upload failed."
        );
    }

    return {
        url: result.secure_url,
        publicId: result.public_id
    };
}

// --------------------------------------------------
// IMAGE OPTIMIZATION
// --------------------------------------------------

async function optimizeImage(file) {
    const image = await loadImage(file);

    let width = image.width;
    let height = image.height;

    if (
        width > MAX_IMAGE_DIMENSION ||
        height > MAX_IMAGE_DIMENSION
    ) {
        const scale = Math.min(
            MAX_IMAGE_DIMENSION / width,
            MAX_IMAGE_DIMENSION / height
        );

        width = Math.round(width * scale);
        height = Math.round(height * scale);
    }

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    let quality = 0.82;
    let blob;

    do {
        canvas.width = width;
        canvas.height = height;

        context.drawImage(
            image,
            0,
            0,
            width,
            height
        );

        blob = await canvasToBlob(canvas, quality);

        if (blob.size <= MAX_OUTPUT_FILE_SIZE) {
            break;
        }

        if (quality > 0.55) {
            quality -= 0.07;
        } else if (width > 800) {
            width = Math.round(width * 0.85);
            height = Math.round(height * 0.85);
        } else {
            break;
        }

    } while (true);

    return new File(
        [blob],
        `lost-found-${Date.now()}.jpg`,
        {
            type: "image/jpeg",
            lastModified: Date.now()
        }
    );
}

function loadImage(file) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const url = URL.createObjectURL(file);

        image.onload = () => {
            URL.revokeObjectURL(url);
            resolve(image);
        };

        image.onerror = () => {
            URL.revokeObjectURL(url);

            reject(
                new Error("Could not read the selected image.")
            );
        };

        image.src = url;
    });
}

function canvasToBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) {
                resolve(blob);
            } else {
                reject(
                    new Error("Image compression failed.")
                );
            }
        }, "image/jpeg", quality);
    });
}

// --------------------------------------------------
// FORM MESSAGES
// --------------------------------------------------

function showFormMessage(message, type) {
    formMessage.textContent = message;

    formMessage.className =
        `lf-message ${type ? `lf-message-${type}` : ""}`;
}

// Initial public listing
loadPublicItems();
